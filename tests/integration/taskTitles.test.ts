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
import { randomUUID } from "node:crypto";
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
  sqlite.exec(`CREATE TABLE project_memory_search_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
    source_type TEXT NOT NULL, source_id INTEGER NOT NULL, title TEXT NOT NULL,
    content TEXT NOT NULL, raw_only INTEGER NOT NULL DEFAULT 0, content_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`);
  sqlite.exec(
    "CREATE VIRTUAL TABLE project_memory_search_fts USING fts5(title,content,tokenize='trigram')"
  );
});
beforeEach(() => {
  sqlite.exec("SAVEPOINT deletion_test");
});
afterEach(() => {
  sqlite.exec("ROLLBACK TO deletion_test; RELEASE deletion_test");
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
  const req = requirement("REQ-A"),
    other = requirement("REQ-B");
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
  const preview = () => api.requirement.previewDelete(target);
  const remove = (confirmation: string) =>
    api.requirement.deleteWithTasks({ ...target, confirmation });
  return {
    owner,
    member,
    req,
    other,
    target,
    api,
    memberApi,
    version,
    add,
    preview,
    remove,
  };
}

const tables = [
  schema.projectPlanItems,
  schema.projectTaskRequirementLinks,
  schema.projectPlanItemEvents,
  schema.auditLogs,
  schema.projectEvents,
  schema.domainOutbox,
];
function counts() {
  return tables.map(table => db.select().from(table).all().length);
}
function taskRow(id: number) {
  return db
    .select()
    .from(schema.projectPlanItems)
    .where(eq(schema.projectPlanItems.id, id))
    .get()!;
}
function preview(
  f: ReturnType<typeof fixture>,
  title: string,
  excludeTaskId?: number
) {
  return f.memberApi.projectPlan.checkTaskTitle({
    projectId: f.target.projectId,
    title,
    excludeTaskId,
  });
}

it("matches trim-exact names across requirements, includes done but excludes cancelled/deleted/phase/other projects", async () => {
  const f = fixture();
  const [a] = await f.add(" 同名 ");
  const consent = await preview(f, "同名");
  const [b] = await f.api.projectPlan.createTasks({
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    tasks: [
      {
        title: "同名",
        requirementIds: [f.other.id],
        duplicateTitleConfirmation: consent.confirmation,
      },
    ],
  });
  db.update(schema.projectPlanItems)
    .set({ status: "done" })
    .where(eq(schema.projectPlanItems.id, a.id))
    .run();
  const [cancelled] = await f.add("取消"),
    [deleted] = await f.add("删除");
  db.update(schema.projectPlanItems)
    .set({ title: "同名", status: "cancelled" })
    .where(eq(schema.projectPlanItems.id, cancelled.id))
    .run();
  db.update(schema.projectPlanItems)
    .set({ title: "同名", deletedAt: new Date() })
    .where(eq(schema.projectPlanItems.id, deleted.id))
    .run();
  db.insert(schema.projectPlanItems)
    .values({
      projectId: f.target.projectId,
      code: "PHASE-999",
      title: "同名",
      itemType: "phase",
      createdBy: f.owner.id,
    })
    .run();
  const otherProject = db
    .insert(schema.projects)
    .values({
      code: "PRJ-other",
      name: "隔离项目",
      customerGroupId: 1,
      ownerUserId: f.owner.id,
    })
    .returning()
    .get();
  db.insert(schema.projectPlanItems)
    .values({
      projectId: otherProject.id,
      code: "TASK-999",
      title: "同名",
      itemType: "task",
      createdBy: f.owner.id,
    })
    .run();
  const before = counts(),
    version = f.version();
  const result = await preview(f, "\u3000同名\u00a0");
  expect(result.matches.map(row => row.id)).toEqual([a.id, b.id]);
  expect(result.matches.map(row => row.requirements[0].id)).toEqual([
    f.req.id,
    f.other.id,
  ]);
  expect((await preview(f, "同名", a.id)).matches.map(row => row.id)).toEqual([
    b.id,
  ]);
  expect((await preview(f, "同 名")).matches).toEqual([]);
  expect(counts()).toEqual(before);
  expect(f.version()).toBe(version);
});

it("allows consecutive default creation but requires consent for manual rename to that default", async () => {
  const f = fixture();
  await f.add("新任务");
  await f.add("新任务");
  const [task] = await f.add("独立");
  const input = {
    itemId: task.id,
    title: "新任务",
    expectedVersion: task.version,
    expectedProjectVersion: f.version(),
  };
  const before = counts();
  await expect(f.memberApi.projectPlan.updateItem(input)).rejects.toMatchObject(
    { code: "CONFLICT" }
  );
  expect(taskRow(task.id).title).toBe("独立");
  expect(counts()).toEqual(before);
  const consent = await preview(f, "新任务", task.id);
  await f.memberApi.projectPlan.updateItem({
    ...input,
    duplicateTitleConfirmation: consent.confirmation,
  });
  expect(taskRow(task.id).title).toBe("新任务");
});

it("does not require consent for self or unchanged old duplicate titles and keeps requirement names separate", async () => {
  const f = fixture();
  const [task] = await f.add(f.req.title);
  expect((await preview(f, task.title, task.id)).matches).toEqual([]);
  await f.memberApi.projectPlan.updateItem({
    itemId: task.id,
    title: task.title,
    notes: "仅改备注",
    expectedVersion: task.version,
    expectedProjectVersion: f.version(),
  });
  expect(taskRow(task.id).notes).toBe("仅改备注");
});

it("rechecks consent and optimistic versions after another member adds a match; never overwrites", async () => {
  const f = fixture();
  const [target] = await f.add("原名");
  await f.add("目标");
  const old = await preview(f, "目标", target.id),
    oldVersion = f.version();
  const consent = await preview(f, "目标");
  await f.api.projectPlan.createTasks({
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    tasks: [
      {
        title: "目标",
        requirementIds: [f.other.id],
        duplicateTitleConfirmation: consent.confirmation,
      },
    ],
  });
  const input = {
    itemId: target.id,
    title: "目标",
    expectedVersion: target.version,
    expectedProjectVersion: oldVersion,
    duplicateTitleConfirmation: old.confirmation,
  };
  await expect(f.memberApi.projectPlan.updateItem(input)).rejects.toMatchObject(
    { code: "CONFLICT" }
  );
  await expect(
    f.memberApi.projectPlan.updateItem({
      ...input,
      expectedProjectVersion: f.version(),
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(taskRow(target.id).title).toBe("原名");
  const current = await preview(f, "目标", target.id);
  await f.memberApi.projectPlan.updateItem({
    ...input,
    expectedProjectVersion: f.version(),
    duplicateTitleConfirmation: current.confirmation,
  });
  expect(taskRow(target.id).title).toBe("目标");
});

it("rechecks on create and rolls back an earlier insertion in the same batch", async () => {
  const f = fixture();
  expect((await preview(f, "新出现")).matches).toEqual([]);
  await f.add("新出现");
  const before = counts(),
    version = f.version();
  await expect(
    f.memberApi.projectPlan.createTasks({
      projectId: f.target.projectId,
      expectedProjectVersion: version,
      tasks: [
        { title: "不可部分写入", requirementIds: [f.req.id] },
        { title: "新出现", requirementIds: [f.other.id] },
      ],
    })
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(counts()).toEqual(before);
  expect(f.version()).toBe(version);
});

it("replays a confirmed duplicate create after a lost response without asking again or adding rows", async () => {
  const f = fixture();
  await f.add("可重试同名");
  const consent = await preview(f, "可重试同名");
  const input = {
    projectId: f.target.projectId,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
    tasks: [
      {
        title: "可重试同名",
        requirementIds: [f.req.id],
        duplicateTitleConfirmation: consent.confirmation,
      },
    ],
  };
  const result = await f.memberApi.projectPlan.createTasks(input),
    before = counts();
  expect(await f.memberApi.projectPlan.createTasks(input)).toEqual(result);
  expect(counts()).toEqual(before);
});

it("covers the manual confirm-demand-and-create entry without partially confirming the requirement", async () => {
  const f = fixture();
  await f.add("已有任务");
  db.update(schema.requirements)
    .set({ status: "proposed" })
    .where(eq(schema.requirements.id, f.other.id))
    .run();
  const before = counts(),
    version = f.version();
  const input = {
    requirementId: f.other.id,
    expectedVersion: f.other.version,
    expectedProjectVersion: version,
    confirmationNote: "人工验收",
    task: { title: "已有任务" },
  };
  await expect(
    f.api.requirement.confirmAndCreateTask(input)
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(counts()).toEqual(before);
  expect(f.version()).toBe(version);
  expect(
    db
      .select()
      .from(schema.requirements)
      .where(eq(schema.requirements.id, f.other.id))
      .get()!.status
  ).toBe("proposed");
  const consent = await preview(f, "已有任务");
  await f.api.requirement.confirmAndCreateTask({
    ...input,
    task: { ...input.task, duplicateTitleConfirmation: consent.confirmation },
  });
  expect(
    db
      .select()
      .from(schema.requirements)
      .where(eq(schema.requirements.id, f.other.id))
      .get()!.status
  ).toBe("confirmed");
});

it("keeps title writes, audit, events and project revision atomic on outbox failure", async () => {
  const f = fixture();
  const [task] = await f.add("原名");
  await f.add("目标");
  const consent = await preview(f, "目标", task.id),
    before = counts(),
    version = f.version();
  sqlite.exec(
    "CREATE TRIGGER title_fault BEFORE INSERT ON domain_outbox WHEN NEW.event_type='project_plan.item_updated' BEGIN SELECT RAISE(ABORT, 'title fault'); END"
  );
  await expect(
    f.memberApi.projectPlan.updateItem({
      itemId: task.id,
      title: "目标",
      expectedVersion: task.version,
      expectedProjectVersion: version,
      duplicateTitleConfirmation: consent.confirmation,
    })
  ).rejects.toThrow();
  expect(counts()).toEqual(before);
  expect(f.version()).toBe(version);
  expect(taskRow(task.id).title).toBe("原名");
});

it("does not expose foreign requirement details and denies revoked membership before lookup", async () => {
  const f = fixture();
  const [task] = await f.add("可见");
  const otherProject = db
    .insert(schema.projects)
    .values({
      code: "SECRET",
      name: "私有",
      customerGroupId: 1,
      ownerUserId: f.owner.id,
      accessLevel: "confidential",
    })
    .returning()
    .get();
  const otherReq = db
    .insert(schema.requirements)
    .values({
      projectId: otherProject.id,
      code: "SECRET-REQ",
      title: "不可泄露",
      createdBy: f.owner.id,
    })
    .returning()
    .get();
  db.insert(schema.projectTaskRequirementLinks)
    .values({
      projectId: f.target.projectId,
      taskId: task.id,
      requirementId: otherReq.id,
      createdBy: f.owner.id,
    })
    .run();
  const check = await preview(f, "可见");
  expect(JSON.stringify(check)).not.toContain("不可泄露");
  await expect(
    f.memberApi.projectPlan.checkTaskTitle({
      projectId: otherProject.id,
      title: "可见",
    })
  ).rejects.toThrow();
  db.update(schema.projectMembers)
    .set({ leftAt: new Date() })
    .where(eq(schema.projectMembers.userId, f.member.id))
    .run();
  await expect(preview(f, "可见")).rejects.toThrow();
});

it("combines title consent with persisted people, dates, moving and deleting the former requirement", async () => {
  const f = fixture();
  const [task] = await f.add("原任务");
  await f.add("同名目标", [f.other.id]);
  await f.api.projectPlan.assignTask({
    taskId: task.id,
    ownerUserId: f.owner.id,
    collaboratorIds: [f.member.id],
    expectedVersion: taskRow(task.id).version,
    expectedProjectVersion: f.version(),
  });
  await f.api.projectPlan.updateItem({
    itemId: task.id,
    plannedStartDate: "2026-12-10",
    plannedEndDate: "2026-12-11",
    expectedVersion: taskRow(task.id).version,
    expectedProjectVersion: f.version(),
  });
  const consent = await preview(f, "同名目标", task.id);
  await f.api.projectPlan.updateItem({
    itemId: task.id,
    title: "同名目标",
    duplicateTitleConfirmation: consent.confirmation,
    expectedVersion: taskRow(task.id).version,
    expectedProjectVersion: f.version(),
  });
  await f.api.projectPlan.linkRequirement({
    taskId: task.id,
    requirementId: f.other.id,
    previousRequirementId: f.req.id,
    expectedVersion: taskRow(task.id).version,
    expectedProjectVersion: f.version(),
    operationId: randomUUID(),
  });
  await f.remove((await f.preview()).confirmation);
  const current = (
    await f.memberApi.projectPlan.list({ projectId: f.target.projectId })
  ).unassignedTasks.find(row => row.id === task.id)!;
  expect(current).toMatchObject({
    title: "同名目标",
    ownerUserId: f.owner.id,
    plannedStartDate: "2026-12-10",
    plannedEndDate: "2026-12-11",
    deletedAt: null,
  });
  expect(current.collaborators.map(person => person.userId)).toEqual([
    f.member.id,
  ]);
  expect(current.requirements.map(req => req.id)).toEqual([f.other.id]);
});
