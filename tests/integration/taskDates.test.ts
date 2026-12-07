import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectSpace: true,
      featureProjectPlan: true,
      featureProjectMemoryWrite: true,
      featureProjectDelivery: true,
      featureProjectMemorySearch: true,
    },
  };
});

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(),
  sqlite = getSqliteClient();
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  for (const sql of await generateSQLiteMigration(
    empty,
    await generateSQLiteDrizzleJson(schema)
  ))
    sqlite.exec(sql);
});
beforeEach(() => {
  sqlite.exec("SAVEPOINT dates_test");
});
afterEach(() => {
  sqlite.exec("ROLLBACK TO dates_test; RELEASE dates_test");
});
afterAll(() => {
  sqlite.close();
});

function fixture() {
  const user = (username: string) =>
    db
      .insert(schema.users)
      .values({
        username,
        passwordHash: "fixture-no-login",
        status: "approved",
      })
      .returning()
      .get();
  const owner = user("owner"),
    member = user("member");
  const customer = db
    .insert(schema.customerGroups)
    .values({ name: "合成客户", normalizedName: "synthetic" })
    .returning()
    .get();
  const project = db
    .insert(schema.projects)
    .values({
      code: "PRJ-1",
      name: "合成项目",
      customerGroupId: customer.id,
      ownerUserId: owner.id,
    })
    .returning()
    .get();
  for (const u of [owner, member])
    db.insert(schema.projectMembers)
      .values({
        projectId: project.id,
        userId: u.id,
        role: "developer",
        createdBy: owner.id,
      })
      .run();
  function requirement(code: string) {
    return db
      .insert(schema.requirements)
      .values({
        projectId: project.id,
        code,
        title: code,
        status: "confirmed",
        createdBy: owner.id,
      })
      .returning()
      .get();
  }
  const req = requirement("REQ-A");
  const target = { requirementId: req.id, projectId: project.id };
  const client = (actor: typeof owner) =>
    appRouter.createCaller({
      req: new Request("http://isolated.test"),
      resHeaders: new Headers(),
      user: actor,
    });
  const api = client(owner),
    memberApi = client(member);
  const version = () =>
    db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, project.id))
      .get()!.version;
  const add = (title: string, ids = [req.id]) =>
    memberApi.projectPlan.createTasks({
      projectId: project.id,
      expectedProjectVersion: version(),
      tasks: [{ title, priority: "medium", requirementIds: ids }],
    });
  return { req, target, api, memberApi, version, add };
}

const dates = { plannedStartDate: "2028-02-28", plannedEndDate: "2028-02-29" };
function stateSnapshot() {
  return ["projects", "requirements", "project_plan_items", "project_task_requirement_links",
    "project_plan_item_events", "project_events", "audit_logs", "domain_outbox"]
    .map(name => sqlite.prepare("SELECT * FROM " + name).all());
}
const readTask = (id: number) => db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, id)).get()!;
it("saves complete, partial, same-day and empty pairs across members with version protection", async () => {
  const f = fixture();
  const [task] = await f.api.projectPlan.createTasks({ projectId: f.target.projectId, expectedProjectVersion: f.version(),
    tasks: [{ title: "日期任务", requirementIds: [f.req.id], priority: "medium", ...dates }] });
  const update = (patch: Partial<typeof dates> | { plannedStartDate: null; plannedEndDate: null }) => {
    const current = readTask(task.id);
    return f.memberApi.projectPlan.updateItem({ itemId: task.id, expectedVersion: current.version,
      expectedProjectVersion: f.version(), ...patch });
  };
  await update({ plannedStartDate: "2028-02-29" });
  expect(readTask(task.id)).toMatchObject({ plannedStartDate: "2028-02-29", plannedEndDate: "2028-02-29" });
  const staleVersion = readTask(task.id).version;
  await update({ plannedEndDate: "2028-03-01" });
  const before = stateSnapshot();
  await expect(f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: staleVersion,
    expectedProjectVersion: f.version(), ...dates })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(stateSnapshot()).toEqual(before);
  const plan = await f.api.projectPlan.list({ projectId: f.target.projectId });
  expect(plan.unassignedTasks.find(row => row.id === task.id)).toMatchObject({
    plannedStartDate: "2028-02-29", plannedEndDate: "2028-03-01",
  });
  await update({ plannedStartDate: null, plannedEndDate: null });
  expect(readTask(task.id)).toMatchObject({ plannedStartDate: null, plannedEndDate: null });
});
it.each([
  { plannedStartDate: null },
  { plannedEndDate: "2028-02-27" },
  { plannedEndDate: "2028-02-30" },
  { plannedStartDate: "2027-02-29", plannedEndDate: "2027-03-01" },
])("rejects an invalid resulting pair atomically: %j", async patch => {
  const f = fixture(); const [task] = await f.add("原排期");
  db.update(schema.projectPlanItems).set(dates).where(eq(schema.projectPlanItems.id, task.id)).run();
  const before = stateSnapshot();
  await expect(f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: task.version,
    expectedProjectVersion: f.version(), notes: "不可部分保存", ...patch })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(stateSnapshot()).toEqual(before);
});
it("rolls back a batch and requirement confirmation when a new task has an incomplete pair", async () => {
  const f = fixture(); const before = stateSnapshot();
  await expect(f.api.projectPlan.createTasks({ projectId: f.target.projectId, expectedProjectVersion: f.version(),
    tasks: [{ title: "合法", priority: "medium", requirementIds: [f.req.id], ...dates },
      { title: "非法", priority: "medium", requirementIds: [f.req.id], plannedEndDate: dates.plannedEndDate }],
  })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(stateSnapshot()).toEqual(before);
  db.update(schema.requirements).set({ status: "proposed" }).where(eq(schema.requirements.id, f.req.id)).run();
  const proposed = stateSnapshot();
  await expect(f.api.requirement.confirmAndCreateTask({ requirementId: f.req.id, expectedVersion: 0,
    expectedProjectVersion: f.version(), confirmationNote: "合成确认",
    task: { title: "非法", priority: "medium", plannedEndDate: dates.plannedEndDate },
  })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(stateSnapshot()).toEqual(proposed);
});
it("reads legacy invalid dates without silently repairing them and permits unrelated edits", async () => {
  const f = fixture(); const [task] = await f.add("历史任务");
  db.update(schema.projectPlanItems).set({ plannedStartDate: "2026-02-30", plannedEndDate: null })
    .where(eq(schema.projectPlanItems.id, task.id)).run();
  expect((await f.api.projectPlan.list({ projectId: f.target.projectId })).unassignedTasks[0])
    .toMatchObject({ plannedStartDate: "2026-02-30", plannedEndDate: null });
  await f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: task.version,
    expectedProjectVersion: f.version(), notes: "保留旧排期" });
  expect(readTask(task.id)).toMatchObject({ plannedStartDate: "2026-02-30", plannedEndDate: null });
  await f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: readTask(task.id).version,
    expectedProjectVersion: f.version(), ...dates });
  expect(readTask(task.id)).toMatchObject(dates);
});

for (const itemType of ["task", "phase"] as const) {
  it.each([
    { plannedStartDate: "2026-03-01", plannedEndDate: null },
    { plannedStartDate: "2026-02-30", plannedEndDate: "2026-03-01" },
  ])(`${itemType} full-form notes save preserves an unchanged legacy pair: %j`, async legacyDates => {
    const f = fixture();
    const item = itemType === "task"
      ? (await f.add("历史任务"))[0]
      : await f.api.projectPlan.createPhase({
          projectId: f.target.projectId,
          expectedProjectVersion: f.version(),
          title: "历史阶段",
        });
    db.update(schema.projectPlanItems).set(legacyDates)
      .where(eq(schema.projectPlanItems.id, item.id)).run();
    // Match ProjectPlanPanel's full-form request, including the unchanged dates.
    const fullForm = {
      title: item.title,
      description: item.description,
      expectedOutcome: item.expectedOutcome,
      ...(itemType === "task" ? {
        priority: "medium" as const,
        estimatedDays: item.estimatedDays,
        actualOutcome: item.actualOutcome,
        dependencyNote: item.dependencyNote,
      } : {}),
      ...legacyDates,
      notes: "仅修改备注",
    };
    const request = () => ({
      itemId: item.id,
      expectedVersion: readTask(item.id).version,
      expectedProjectVersion: f.version(),
      ...fullForm,
    });
    const firstRequest = request();
    await f.memberApi.projectPlan.updateItem(firstRequest);
    const plan = await f.api.projectPlan.list({ projectId: f.target.projectId });
    expect([...plan.phases, ...plan.unassignedTasks].find(row => row.id === item.id))
      .toMatchObject({ ...legacyDates, notes: fullForm.notes, version: item.version + 1 });

    const saved = stateSnapshot();
    await expect(f.api.projectPlan.updateItem({
      ...firstRequest, expectedProjectVersion: f.version(), notes: "旧版本不能绕过",
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(stateSnapshot()).toEqual(saved);

    for (const invalid of [
      { plannedStartDate: "2026-03-02", plannedEndDate: null },
      { plannedStartDate: "2026-03-02", plannedEndDate: "2026-03-01" },
      { plannedStartDate: "2027-02-29", plannedEndDate: "2027-03-01" },
    ]) {
      await expect(f.api.projectPlan.updateItem({
        ...request(), ...invalid, notes: "非法日期不能部分保存备注",
      })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(stateSnapshot()).toEqual(saved);
    }

    // Each repair starts from the legacy pair, not from a previous valid repair.
    for (const repaired of [
      { plannedStartDate: null, plannedEndDate: null },
      dates,
    ]) {
      db.update(schema.projectPlanItems).set(legacyDates)
        .where(eq(schema.projectPlanItems.id, item.id)).run();
      await f.api.projectPlan.updateItem({ ...request(), ...repaired });
      expect(readTask(item.id)).toMatchObject({ ...repaired, notes: fullForm.notes });
    }
  });
}
