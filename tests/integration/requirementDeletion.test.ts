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
import { rebuildProjectMemorySearch, searchProjectMemory } from "../../api/services/projectMemorySearch";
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

it("reconfirms changes, preserves delivery history and commits a retry only once", async () => {
  const f = fixture();
  expect(await f.preview()).toMatchObject({ taskCount: 0, title: "REQ-A" });
  for (const name of ["一", "二", "三"]) await f.add(name);
  const first = await f.preview();
  await f.add("四");
  expect(await f.remove(first.confirmation)).toMatchObject({
    status: "changed",
    preview: { taskCount: 4 },
  });
  const [unrelated] = await f.add("保留任务", [f.other.id]);
  const delivery = db
    .insert(schema.deliveryVersions)
    .values({
      projectId: f.target.projectId,
      versionNo: "v1",
      name: "交付",
      scope: "测试",
      createdBy: f.owner.id,
    })
    .returning()
    .get();
  db.insert(schema.deliveryRequirementLinks)
    .values({
      ...f.target,
      deliveryVersionId: delivery.id,
      createdBy: f.owner.id,
    })
    .run();
  const { confirmation } = await f.preview();
  await expect(
    f.memberApi.requirement.deleteWithTasks({ ...f.target, confirmation })
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const version = f.version();
  expect(await f.remove(confirmation)).toEqual({
    status: "deleted",
    taskCount: 4,
  });
  expect(await f.remove(confirmation)).toEqual({ status: "alreadyDeleted" });
  expect(f.version()).toBe(version + 1);
  const rows = await f.memberApi.requirement.list({
    projectId: f.target.projectId,
  });
  expect(rows.map(row => row.id)).toEqual([f.other.id]);
  const plan = await f.memberApi.projectPlan.list({
    projectId: f.target.projectId,
  });
  expect(plan.unassignedTasks.map(row => row.id)).toEqual([unrelated.id]);
  const historical = await f.api.delivery.getVersion({
    deliveryVersionId: delivery.id,
  });
  expect(historical.requirements[0]).toMatchObject({
    id: f.req.id,
    deletedBy: f.owner.id,
    deletedAt: expect.any(Date),
  });
  expect(
    db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "requirement.deleted"))
      .all()
  ).toHaveLength(1);
  await expect(f.add("迟到的任务")).rejects.toThrow();
});

it("compares task identities even at the same count and project version, and blocks ambiguous links", async () => {
  const f = fixture();
  const [a] = await f.add("原任务"),
    [b] = await f.add("替换任务", [f.other.id]);
  const first = await f.preview();
  // A legacy writer substitutes the task without participating in project versioning.
  db.update(schema.projectTaskRequirementLinks)
    .set({ requirementId: f.other.id })
    .where(eq(schema.projectTaskRequirementLinks.taskId, a.id))
    .run();
  db.update(schema.projectTaskRequirementLinks)
    .set({ requirementId: f.req.id })
    .where(eq(schema.projectTaskRequirementLinks.taskId, b.id))
    .run();
  expect(await f.remove(first.confirmation)).toMatchObject({
    status: "changed",
    preview: { taskCount: 1 },
  });
  db.insert(schema.projectTaskRequirementLinks)
    .values({
      projectId: f.target.projectId,
      taskId: b.id,
      requirementId: f.other.id,
      createdBy: f.owner.id,
    })
    .run();
  const blocked = await f.preview();
  expect(blocked.blockedTasks).toEqual([{ code: b.code, title: b.title }]);
  expect(await f.remove(blocked.confirmation)).toMatchObject({
    status: "changed",
    preview: { blockedTasks: blocked.blockedTasks },
  });
  expect(
    db
      .select()
      .from(schema.projectPlanItems)
      .all()
      .every(row => !row.deletedAt)
  ).toBe(true);
});

it("rolls back both levels, the project revision and the audit when an outbox write fails", async () => {
  const f = fixture();
  await f.add("应保留");
  const version = f.version(),
    { confirmation } = await f.preview();
  sqlite.exec(`CREATE TRIGGER fail_delete BEFORE INSERT ON domain_outbox WHEN NEW.event_type='requirement.deleted'
    BEGIN SELECT RAISE(ABORT, 'synthetic deletion fault'); END`);
  await expect(f.remove(confirmation)).rejects.toThrow();
  expect(f.version()).toBe(version);
  expect((await f.preview()).confirmation).toBe(confirmation);
  expect(
    db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "requirement.deleted"))
      .all()
  ).toHaveLength(0);
  expect(
    db
      .select()
      .from(schema.projectEvents)
      .where(eq(schema.projectEvents.actionType, "requirement.deleted"))
      .all()
  ).toHaveLength(0);
});

it("protects the last owner, permits an atomic explicit reassignment and deletes a zero-task requirement", async () => {
  const f = fixture();
  await expect(f.add("无归属", [])).rejects.toThrow();
  await expect(f.add("双归属", [f.req.id, f.other.id])).rejects.toThrow();
  const [task] = await f.add("改挂");
  const input = { taskId: task.id, expectedProjectVersion: f.version() };
  await expect(
    f.api.projectPlan.unlinkRequirement({ ...input, requirementId: f.req.id })
  ).rejects.toThrow(/保留/);
  await expect(
    f.api.projectPlan.linkRequirement({ ...input, requirementId: f.other.id })
  ).rejects.toThrow(/归属/);
  expect(
    await f.api.projectPlan.linkRequirement({
      ...input,
      requirementId: f.other.id,
      previousRequirementId: f.req.id,
    })
  ).toEqual({ linked: true });
  const preview = await f.preview();
  expect(preview.taskCount).toBe(0);
  expect(await f.remove(preview.confirmation)).toEqual({
    status: "deleted",
    taskCount: 0,
  });
  expect(
    (await f.memberApi.projectPlan.list({ projectId: f.target.projectId }))
      .unassignedTasks[0].requirements[0].id
  ).toBe(f.other.id);
});

it("excludes deleted requirements from title checks and create/update warnings", async () => {
  const f = fixture();
  const projectId = f.target.projectId;
  expect(await f.api.requirement.duplicateTitleCodes({ projectId, title: f.req.title })).toEqual([f.req.code]);
  await f.remove((await f.preview()).confirmation);
  expect(await f.api.requirement.duplicateTitleCodes({ projectId, title: f.req.title })).toEqual([]);
  const created = await f.api.requirement.create({
    projectId, expectedProjectVersion: f.version(), title: f.req.title, priority: "medium",
  });
  expect(created.duplicateCodes).toEqual([]);
  const updated = await f.api.requirement.update({
    requirementId: f.other.id, expectedVersion: f.other.version,
    expectedProjectVersion: f.version(), title: f.req.title, changeReason: "合并回归",
  });
  expect(updated.duplicateCodes).toEqual([created.code]);
});

it.each(["检索样本", "检索"])("filters stale indexed facts immediately after deletion for %s", async query => {
  const f = fixture();
  const projectId = f.target.projectId;
  const [removedTask] = await f.add("检索样本撤回任务");
  const [keptTask] = await f.add("检索样本保留任务", [f.other.id]);
  db.update(schema.requirements).set({ customerStatement: "检索样本正文" }).run();
  db.update(schema.projectPlanItems).set({ description: "检索样本正文" }).run();
  const project = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()!;
  const source = db.insert(schema.sourceDocuments).values({
    projectId, customerGroupId: project.customerGroupId, sourceType: "manual",
    title: "检索样本原文", occurredAt: new Date(), createdBy: f.owner.id,
  }).returning().get();
  db.insert(schema.sourceDocumentExtractions).values({
    sourceDocumentId: source.id, status: "ready", parserType: "text",
    parserVersion: "fixture", contentText: "检索样本正文",
  }).run();
  rebuildProjectMemorySearch(projectId);
  const search = (limit = 30) => f.memberApi.projectMemory.search({ projectId, query, limit });
  const keys = (rows: unknown[]) => rows.map(row => {
    const hit = row as { sourceType: string; sourceId: number };
    return hit.sourceType + ":" + hit.sourceId;
  }).sort();
  const kept = ["requirement:" + f.other.id, "project_task:" + keptTask.id];
  const removed = ["requirement:" + f.req.id, "project_task:" + removedTask.id];
  const raw = "source_document:" + source.id;
  expect(keys(await search())).toEqual([...kept, ...removed, raw].sort());
  if ([...query].length >= 3) {
    // Prove the real trigram FTS contains these hits, not just the LIKE fallback.
    expect(sqlite.prepare("SELECT count(*) n FROM project_memory_search_fts WHERE project_memory_search_fts MATCH ?")
      .get('"' + query + '"')).toEqual({ n: 5 });
  }
  const indexBefore = sqlite.prepare("SELECT * FROM project_memory_search_chunks ORDER BY id").all();
  await f.remove((await f.preview()).confirmation);
  // No Worker or rebuild runs after deletion; the old index is still present.
  expect(sqlite.prepare("SELECT * FROM project_memory_search_chunks ORDER BY id").all()).toEqual(indexBefore);
  const visible = await search();
  expect(keys(visible)).toEqual([...kept, raw].sort());
  expect(await search(1)).toEqual(visible.slice(0, 1));
  const publicHits = searchProjectMemory(projectId, query, 30, false);
  expect(keys(publicHits)).toEqual(kept.sort());
  expect(searchProjectMemory(projectId, query, 1, false)).toEqual(publicHits.slice(0, 1));
  expect(searchProjectMemory(projectId + 999, query, 30, true)).toEqual([]);
});
