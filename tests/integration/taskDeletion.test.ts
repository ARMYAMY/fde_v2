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
import { randomUUID } from "node:crypto";
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectSpace: true,
      featureProjectMemoryAi: true,
      projectMemoryAiAudience: "owners",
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
  sqlite.exec("CREATE VIRTUAL TABLE project_memory_search_fts USING fts5(title,content,tokenize='trigram')");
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

async function deletion(f: ReturnType<typeof fixture>, taskId: number) {
  const target = { projectId: f.target.projectId, taskId };
  return { ...target, ...await f.api.projectPlan.previewDeleteTask(target), operationId: randomUUID() };
}
function businessSnapshot() {
  return JSON.stringify(["projects", "requirements", "project_plan_items", "project_task_requirement_links",
    "project_task_collaborators", "project_plan_item_events", "project_events", "audit_logs", "domain_outbox"]
    .map(table => sqlite.prepare(`select * from ${table} order by rowid`).all()));
}

it("deletes only the selected task, preserves history/links and replays a lost response once", async () => {
  const f = fixture();
  const [task] = await f.add("删除对象"), [kept] = await f.add("保留对象");
  const input = await deletion(f, task.id);
  const before = f.version();
  expect(await f.api.projectPlan.deleteTask(input)).toMatchObject({ status: "deleted" });
  const committed = businessSnapshot();
  expect(await f.api.projectPlan.deleteTask(input)).toMatchObject({ status: "alreadyDeleted" });
  expect(businessSnapshot()).toBe(committed);
  expect(f.version()).toBe(before + 1);
  expect((await f.memberApi.requirement.list({ projectId: input.projectId })).find(r => r.id === f.req.id)?.taskCount).toBe(1);
  const plan = await f.memberApi.projectPlan.list({ projectId: input.projectId });
  expect(plan.unassignedTasks.map(t => t.id)).toEqual([kept.id]);
  expect(db.select().from(schema.projectTaskRequirementLinks).where(eq(schema.projectTaskRequirementLinks.taskId, task.id)).all()).toHaveLength(1);
  expect(db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, task.id)).get()).toMatchObject({
    deletedAt: expect.any(Date), deletedBy: f.owner.id, version: task.version + 1, title: task.title,
  });
  const history = await f.memberApi.projectPlan.eventHistory({ itemId: task.id });
  expect(history.map(row => row.event.eventType)).toEqual(expect.arrayContaining(["created", "deleted"]));
  await expect(f.api.projectPlan.deleteTask({ ...input, taskId: kept.id })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(businessSnapshot()).toBe(committed);
});

it("requires manager permission, validates project ownership and rechecks account/permission on replay", async () => {
  const f = fixture(); const [task] = await f.add("权限任务"); const input = await deletion(f, task.id);
  const before = businessSnapshot();
  await expect(f.memberApi.projectPlan.previewDeleteTask(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.memberApi.projectPlan.deleteTask(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.api.projectPlan.deleteTask({ ...input, projectId: input.projectId + 999 })).rejects.toThrow();
  await expect(f.api.projectPlan.deleteTask({ ...input, taskId: 999999 })).rejects.toThrow();
  expect(businessSnapshot()).toBe(before);
  await f.api.projectPlan.deleteTask(input);
  db.update(schema.projects).set({ ownerUserId: f.member.id }).where(eq(schema.projects.id, input.projectId)).run();
  await expect(f.api.projectPlan.deleteTask(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  db.update(schema.projects).set({ ownerUserId: f.owner.id }).where(eq(schema.projects.id, input.projectId)).run();
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.owner.id)).run();
  await expect(f.api.projectPlan.deleteTask(input)).rejects.toThrow();
});

it("rejects task/project versions and legacy association changes without deleting or overwriting", async () => {
  const f = fixture(); const [task] = await f.add("版本任务"); const input = await deletion(f, task.id);
  await f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: task.version,
    expectedProjectVersion: f.version(), title: "其他人已修改" });
  const before = businessSnapshot();
  await expect(f.api.projectPlan.deleteTask(input)).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.api.projectPlan.deleteTask({ ...input, expectedProjectVersion: f.version() })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(businessSnapshot()).toBe(before);
  const current = await deletion(f, task.id);
  db.update(schema.projectTaskRequirementLinks).set({ requirementId: f.other.id }).where(eq(schema.projectTaskRequirementLinks.taskId, task.id)).run();
  const moved = businessSnapshot();
  await expect(f.api.projectPlan.deleteTask(current)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(businessSnapshot()).toBe(moved);
});

it("rolls back deletion, links, task events, project version and audit on an outbox failure", async () => {
  const f = fixture(); const [task] = await f.add("回滚任务"); const input = await deletion(f, task.id);
  const before = businessSnapshot();
  sqlite.exec(`CREATE TRIGGER fail_task_delete BEFORE INSERT ON domain_outbox WHEN NEW.event_type='project_plan.task_deleted'
    BEGIN SELECT RAISE(ABORT, 'synthetic deletion fault'); END`);
  await expect(f.api.projectPlan.deleteTask(input)).rejects.toThrow();
  expect(businessSnapshot()).toBe(before);
  sqlite.exec("DROP TRIGGER fail_task_delete");
  expect(await f.api.projectPlan.deleteTask(input)).toMatchObject({ status: "deleted" });
});

it("moves A to B, deletes the last task, then withdraws both requirements without double deletion", async () => {
  const f = fixture(); const [task] = await f.add("改挂后删除");
  await f.api.projectPlan.assignTask({ taskId: task.id, ownerUserId: f.owner.id,
    collaboratorIds: [f.member.id], expectedVersion: task.version, expectedProjectVersion: f.version() });
  await f.api.projectPlan.updateItem({ itemId: task.id, expectedVersion: task.version + 1,
    expectedProjectVersion: f.version(), plannedStartDate: "2026-12-08", plannedEndDate: "2026-12-09" });
  const people = db.select().from(schema.projectTaskCollaborators)
    .where(eq(schema.projectTaskCollaborators.taskId, task.id)).all();
  expect(people.map(person => person.userId)).toEqual([f.member.id]);
  await f.api.projectPlan.linkRequirement({ taskId: task.id, requirementId: f.other.id,
    previousRequirementId: f.req.id, expectedVersion: task.version + 2, expectedProjectVersion: f.version(), operationId: randomUUID() });
  const moved = (await f.memberApi.projectPlan.list({ projectId: f.target.projectId })).unassignedTasks[0];
  expect(moved).toMatchObject({ ownerUserId: f.owner.id, plannedStartDate: "2026-12-08", plannedEndDate: "2026-12-09" });
  expect(moved.collaborators.map(person => person.userId)).toEqual([f.member.id]);
  expect(moved.requirements.map(requirement => requirement.id)).toEqual([f.other.id]);
  await f.api.projectPlan.deleteTask(await deletion(f, task.id));
  const rows = await f.memberApi.requirement.list({ projectId: f.target.projectId });
  expect(rows.map(r => r.taskCount)).toEqual([0, 0]);
  const plan = await f.memberApi.projectPlan.list({ projectId: f.target.projectId });
  expect(plan.unassignedTasks).toEqual([]);
  expect(await f.remove((await f.preview()).confirmation)).toMatchObject({ taskCount: 0 });
  const target = { projectId: f.target.projectId, requirementId: f.other.id };
  expect(await f.api.requirement.deleteWithTasks({ ...target, confirmation: (await f.api.requirement.previewDelete(target)).confirmation })).toMatchObject({ taskCount: 0 });
  const history = await f.api.projectPlan.eventHistory({ itemId: task.id });
  expect(history.filter(r => r.event.eventType === "deleted")).toHaveLength(1);
  expect(history.map(r => r.event.eventType)).toEqual(expect.arrayContaining(["assigned", "requirement_changed"]));
  expect(db.select().from(schema.projectTaskCollaborators)
    .where(eq(schema.projectTaskCollaborators.taskId, task.id)).all()).toEqual(people);
  expect(db.select().from(schema.projectPlanItems).where(eq(schema.projectPlanItems.id, task.id)).get())
    .toMatchObject({ deletedAt: expect.any(Date), ownerUserId: f.owner.id, plannedStartDate: "2026-12-08", plannedEndDate: "2026-12-09" });
});

it("recomputes phase progress and zero-task state while keeping cancelled tasks distinct from deleted tasks", async () => {
  const f = fixture();
  const projectId = f.target.projectId;
  const phase = await f.api.projectPlan.createPhase({ projectId, title: "阶段", expectedProjectVersion: f.version() });
  const [done, waiting, cancelled] = await f.api.projectPlan.createTasks({ projectId, phaseId: phase.id,
    expectedProjectVersion: f.version(), tasks: ["已完成", "待执行", "已取消"].map(title => ({ title, priority: "medium" as const, requirementIds: [f.req.id] })) });
  db.update(schema.projectPlanItems).set({ status: "done", progress: 100 }).where(eq(schema.projectPlanItems.id, done.id)).run();
  db.update(schema.projectPlanItems).set({ status: "cancelled" }).where(eq(schema.projectPlanItems.id, cancelled.id)).run();
  expect((await f.memberApi.projectPlan.list({ projectId })).phases[0].progress).toBe(50);
  await f.api.projectPlan.deleteTask(await deletion(f, waiting.id));
  expect((await f.memberApi.projectPlan.list({ projectId })).phases[0]).toMatchObject({ progress: 100, status: "done" });
  await f.api.projectPlan.deleteTask(await deletion(f, done.id));
  expect((await f.memberApi.projectPlan.list({ projectId })).phases[0].tasks.map(t => t.id)).toEqual([cancelled.id]);
  await f.api.projectPlan.deleteTask(await deletion(f, cancelled.id));
  const plan = await f.memberApi.projectPlan.list({ projectId });
  expect(plan.phases[0]).toMatchObject({ progress: 0, status: "not_started", tasks: [] });
  expect(plan.summary).toMatchObject({ total: 0, completed: 0, overallProgress: 0 });
  expect((await f.memberApi.requirement.list({ projectId })).find(r => r.id === f.req.id)?.taskCount).toBe(0);
});

it("serializes concurrent exact retries and rejects phases or ambiguous historical ownership", async () => {
  const f = fixture(); const [task] = await f.add("并发删除"); const input = await deletion(f, task.id);
  const results = await Promise.all([f.api.projectPlan.deleteTask(input), f.api.projectPlan.deleteTask(input)]);
  expect(results.map(r => r.status).sort()).toEqual(["alreadyDeleted", "deleted"]);
  const [ambiguous] = await f.add("异常关联");
  db.insert(schema.projectTaskRequirementLinks).values({ projectId: input.projectId,
    taskId: ambiguous.id, requirementId: f.other.id, createdBy: f.owner.id }).run();
  await expect(deletion(f, ambiguous.id)).rejects.toMatchObject({ code: "CONFLICT" });
  const phase = db.insert(schema.projectPlanItems).values({ projectId: input.projectId, itemType: "phase", code: "PHASE-X", title: "不能删除阶段", createdBy: f.owner.id }).returning().get();
  await expect(deletion(f, phase.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("retains accepted AI records and explicitly marks their removed task", async () => {
  const f = fixture(); const [task] = await f.add("历史目标");
  const projectId = f.target.projectId;
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()!;
  const source = db.insert(schema.sourceDocuments).values({ projectId, customerGroupId: project.customerGroupId,
    sourceType: "manual", title: "合成资料", occurredAt: new Date(), createdBy: f.owner.id }).returning().get();
  const run = db.insert(schema.projectAiRuns).values({ projectId, sourceScopeJson: [source.id], model: "fixture",
    promptVersion: "fixture", inputHash: "fixture-history", status: "succeeded", createdBy: f.owner.id }).returning().get();
  const candidate = db.insert(schema.projectAiCandidates).values({ projectId, aiRunId: run.id,
    candidateType: "action_item", status: "accepted", sourceDocumentId: source.id, payloadJson: { title: "历史目标" },
    evidenceQuote: "合成资料", evidenceLocatorJson: {}, dedupeKey: "fixture-delete-history",
    acceptedEntityType: "project_plan_item", acceptedEntityId: task.id, reviewedBy: f.owner.id }).returning().get();
  await f.api.projectPlan.deleteTask(await deletion(f, task.id));
  const history = await f.api.projectMemory.aiReviewQueue({ projectId, view: "processed", scope: "all" });
  expect(history.items.find(row => row.id === candidate.id)).toMatchObject({ status: "accepted", acceptedTargetDeleted: true, payloadJson: { title: "历史目标" } });
  expect(db.select().from(schema.projectAiCandidates).where(eq(schema.projectAiCandidates.id, candidate.id)).get()).toEqual(candidate);
});
