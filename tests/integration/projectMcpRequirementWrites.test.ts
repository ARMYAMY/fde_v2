import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { env } from "../../api/lib/env";
import { createToolRegistry } from "../../api/application/mcp/tool";
import { projectTools } from "../../api/application/mcp/projectTools";
import { projectMcpRequirementWriteTools } from "../../api/application/project/mcp/requirementWrites";
import { createManualRequirement, listProjectRequirements } from "../../api/application/project/requirements";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectMemoryWrite: true, featureProjectPlan: true } };
});
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(), sqlite = getSqliteClient();
const create = projectMcpRequirementWriteTools.find(t => t.name === "create_project_requirement")!;
const update = projectMcpRequirementWriteTools.find(t => t.name === "update_project_requirement")!;

beforeAll(async () => {
  const blank = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(blank, current)) sqlite.exec(statement);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT requirement_mcp"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO requirement_mcp; RELEASE requirement_mcp");
  Object.assign(env, { featureProjectSpace: true, featureProjectMemoryWrite: true });
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const user = (username: string) => db.insert(schema.users).values({
    username, role: "user", status: "approved", passwordHash: "fixture-only",
  }).returning({ id: schema.users.id, username: schema.users.username,
    role: schema.users.role, displayName: schema.users.displayName }).get();
  const owner = user("owner"), editor = user("editor"), observer = user("observer"), outsider = user("outsider");
  const createdBy = owner.id;
  const customerGroupId = db.insert(schema.customerGroups).values({ name: "客户", normalizedName: "fixture" }).returning().get().id;
  const project = (code: string) => db.insert(schema.projects).values({
    name: code, code, customerGroupId, ownerUserId: owner.id, accessLevel: "restricted",
  }).returning().get().id;
  const projectId = project("A"), other = project("B");
  for (const id of [projectId, other]) {
    db.insert(schema.projectMembers).values([
      { projectId: id, userId: owner.id, role: "owner", createdBy },
      { projectId: id, userId: editor.id, role: "developer", createdBy },
    ]).run();
  }
  db.insert(schema.projectMembers).values({ projectId, userId: observer.id, role: "observer", createdBy }).run();
  const input = { projectId, expectedProjectVersion: 0, title: "  项目查询  ", stage: "需求分析", operationId: randomUUID() };
  return { projectId, other, customerGroupId, createdBy, owner, editor, observer, outsider, input };
}

function state() {
  return {
    projects: db.select().from(schema.projects).all(),
    requirements: db.select().from(schema.requirements).all(),
    revisions: db.select().from(schema.requirementRevisions).all(),
    audits: db.select().from(schema.auditLogs).all(),
    events: db.select().from(schema.projectEvents).all(),
    outbox: db.select().from(schema.domainOutbox).all(),
    links: db.select().from(schema.projectTaskRequirementLinks).all(),
    evidence: db.select().from(schema.evidenceLinks).all(),
  };
}

async function saved() {
  const f = fixture();
  const response = await create.execute(f.editor, f.input);
  const row = db.select().from(schema.requirements).get()!;
  const edit = { projectId: f.projectId, requirementId: row.id, operationId: randomUUID(),
    title: "正式名称", expectedProjectVersion: 1, expectedVersion: 0 };
  return { ...f, row, edit, response };
}

describe("isolated requirement write tools (#422)", () => {
  it("keeps both writes outside production discovery and denies read-only calls", async () => {
    const { editor, input } = fixture();
    expect(projectMcpRequirementWriteTools).toHaveLength(2);
    const registry = createToolRegistry(projectMcpRequirementWriteTools);
    const actor = { user: editor, tokenId: 1, scopes: ["project:read" as const] };
    expect(registry.list(actor, "rpc")).toEqual([]);
    for (const tool of [create, update]) {
      expect(tool.requiredScope).toBe("project:write");
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(projectTools.some(t => t.name === tool.name)).toBe(false);
      await expect(registry.call(actor, "rpc", tool.name, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(state().requirements).toEqual([]);
  });

  it("commits the selected stage and manual confirmation together and replays a lost response once", async () => {
    const { projectId, editor, input, row, response } = await saved();
    const result = { requirementId: row.id, code: "REQ-001", title: "项目查询", stage: "需求分析",
      status: "confirmed", version: 0, projectVersion: 1, duplicateCodes: [], replayed: false };
    expect(response).toEqual({ ok: true, projectId, operationId: input.operationId, result });
    expect(row).toMatchObject({ title: result.title, code: result.code, status: result.status, stage: result.stage,
      version: 0, priority: "medium", createdBy: editor.id, confirmedBy: editor.id, confirmedAt: row.createdAt,
      confirmationNote: null });
    const before = state();
    expect(before).toMatchObject({
      evidence: [], revisions: [], links: [],
      audits: [{ actorUserId: editor.id, action: "requirement.created", entityId: row.id,
        afterJson: { stage: result.stage, origin: "manual", status: "confirmed", channel: "mcp" } }],
      events: [{ targetId: row.id, createdBy: editor.id, actionType: "requirement.created",
        uniqueKey: "requirement:" + row.id + ":v0", metadataJson: { origin: "manual", channel: "mcp" } }],
      outbox: [{ eventType: "requirement.created", aggregateId: row.id }],
    });
    expect(JSON.stringify(before.events)).not.toContain(input.operationId);
    expect(before.projects.find(p => p.id === projectId)).toMatchObject({ version: 1, memoryRevision: 1 });
    expect(await listProjectRequirements(editor, projectId)).toMatchObject([{ id: row.id, isManual: true }]);
    expect(await create.execute(editor, input)).toMatchObject({ result: { ...result, replayed: true } });
    await expect(create.execute(editor, { ...input, title: "异参" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(update.execute(editor, { ...input, expectedProjectVersion: 1, expectedVersion: 0,
      requirementId: row.id, title: "异操作" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state()).toEqual(before);
  });

  it("keeps the original save version but refreshes the name advisory without granting a new write version", async () => {
    const { projectId, owner, editor, input, edit, row } = await saved();
    const other = createManualRequirement(owner.id, {
      projectId, title: row.title, expectedProjectVersion: 1, priority: "medium",
    });
    expect(other).toMatchObject({ stage: "产品定位", duplicateCodes: [row.code] });
    expect(other).not.toHaveProperty("replayed");
    const before = state();
    expect(await create.execute(editor, { ...input, operationId: input.operationId.toUpperCase() })).toMatchObject({
      result: { requirementId: row.id, code: row.code, projectVersion: 1, duplicateCodes: [other.code], replayed: true },
    });
    await expect(update.execute(editor, edit)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(create.execute(editor, { ...input, expectedProjectVersion: 2 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state()).toEqual(before);
  });

  it("does not resurrect a removed requirement or disclose a saved result after edit rights are lost", async () => {
    const { editor, input, edit, row } = await saved();
    await update.execute(editor, edit);
    db.update(schema.projectMembers).set({ role: "observer" }).where(eq(schema.projectMembers.userId, editor.id)).run();
    const before = state();
    await expect(update.execute(editor, edit)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state()).toEqual(before);
    db.update(schema.projectMembers).set({ role: "developer" }).where(eq(schema.projectMembers.userId, editor.id)).run();
    db.update(schema.requirements).set({ deletedAt: new Date() }).where(eq(schema.requirements.id, row.id)).run();
    const deleted = state();
    await expect(create.execute(editor, input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(update.execute(editor, edit)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state()).toEqual(deleted);
  });

  it("preserves task and source links, number and stage grouping on rename and move", async () => {
    const { editor, observer, row, edit, projectId, customerGroupId, createdBy, input } = await saved();
    const taskId = db.insert(schema.projectPlanItems).values({
      projectId, itemType: "task", code: "T", title: "任务", createdBy,
    }).returning().get().id;
    db.insert(schema.projectTaskRequirementLinks).values({ projectId, taskId, requirementId: row.id, createdBy }).run();
    const sourceDocumentId = db.insert(schema.sourceDocuments).values({
      projectId, customerGroupId, sourceType: "note", title: "来源", occurredAt: new Date(), createdBy,
    }).returning().get().id;
    db.insert(schema.evidenceLinks).values({
      projectId, sourceDocumentId, entityType: "requirement", entityId: row.id, createdBy,
    }).run();
    const { links, evidence } = state();
    expect(await update.execute(editor, edit)).toMatchObject({
      result: { code: row.code, title: edit.title, stage: row.stage, version: 1, projectVersion: 2 },
    });
    const move = { projectId, requirementId: row.id, expectedProjectVersion: 2, expectedVersion: 1,
      operationId: randomUUID(), stage: "软件测试" };
    const result = { requirementId: row.id, code: row.code, title: edit.title, stage: move.stage,
      version: 2, projectVersion: 3, status: "confirmed", duplicateCodes: [] };
    expect(await update.execute(editor, move)).toMatchObject({ operationId: move.operationId, result: { ...result, replayed: false } });
    const after = state();
    expect(await update.execute(editor, move)).toMatchObject({ result: { ...result, replayed: true } });
    await expect(update.execute(editor, { ...move, stage: "程序开发" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(update.execute(editor, edit)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(create.execute(editor, input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state()).toEqual(after);
    expect(after).toMatchObject({ links, evidence, revisions: [
      { revision: 1, changedBy: editor.id, changeReason: "", beforeJson: { title: row.title }, afterJson: { title: edit.title } },
      { revision: 2, changedBy: editor.id, changeReason: "", beforeJson: { stage: row.stage }, afterJson: { stage: move.stage } },
    ] });
    expect(after.audits.filter(a => a.action === "requirement.updated")).toMatchObject([
      { actorUserId: editor.id, afterJson: { title: edit.title } }, { actorUserId: editor.id, afterJson: { stage: move.stage } },
    ]);
    const read = (name: string, stage: string) => projectTools.find(t => t.name === name)!.execute(observer, { projectId, stage });
    expect(await read("list_project_requirements", row.stage)).toMatchObject({ items: [] });
    expect(await read("list_project_requirements", move.stage)).toMatchObject({
      items: [{ id: row.id, code: row.code, title: edit.title, tasks: [{ id: taskId }] }],
    });
    expect(await read("list_project_plan", move.stage)).toMatchObject({
      stages: [{ stage: move.stage, requirements: [{ id: row.id, title: edit.title, taskIds: [taskId] }] }],
    });
  });

  it("returns non-blocking, trim-only duplicate codes across stages but not projects or deleted rows", async () => {
    const { input, editor, other, projectId, createdBy } = fixture();
    const titles = ["项目查询", "项目 查询", "项目查询", "项目查询", " 项目查询　"];
    db.insert(schema.requirements).values(titles.map((title, index) => ({
      title, projectId: index === 2 ? other : projectId, deletedAt: index === 3 ? new Date() : null,
      code: "REQ-00" + (index + 1), createdBy,
    }))).run();
    const duplicateCodes = ["REQ-001", "REQ-005"];
    const savedTitle = await create.execute(editor, input);
    expect(savedTitle).toMatchObject({ result: { duplicateCodes, code: "REQ-006" } });
    const requirementId = db.select().from(schema.requirements).where(eq(schema.requirements.code, "REQ-006")).get()!.id;
    const edit = { projectId, requirementId, operationId: randomUUID(), title: "改名", expectedVersion: 0, expectedProjectVersion: 1 };
    expect(await update.execute(editor, edit)).toMatchObject({ result: { duplicateCodes: [] } });
    const again = { ...edit, title: input.title, stage: "持续迭代", operationId: randomUUID(), expectedVersion: 1, expectedProjectVersion: 2 };
    expect(await update.execute(editor, again)).toMatchObject({ result: { duplicateCodes, stage: again.stage } });
  });

  it("rejects read-only, unrelated or removed members, stale sessions and mismatched project IDs even on replay", async () => {
    const { editor, owner, outsider, observer, input, edit, other } = await saved();
    const before = state();
    for (const user of [observer, outsider]) {
      await expect(create.execute(user, { ...input, expectedProjectVersion: 1, operationId: randomUUID() })).rejects.toThrow();
      await expect(update.execute(user, edit)).rejects.toThrow();
    }
    await expect(update.execute(owner, { ...edit, projectId: other, expectedProjectVersion: 0 })).rejects.toThrow();
    await expect(update.execute(owner, { ...edit, projectId: other })).rejects.toThrow();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, editor.id)).run();
    await expect(create.execute(editor, input)).rejects.toThrow();
    await expect(update.execute({ ...editor, role: "admin" }, edit)).rejects.toThrow();
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, owner.id)).run();
    await expect(update.execute(owner, edit)).rejects.toThrow();
    expect(state()).toEqual(before);
  });

  it("enforces both versions without retrying on behalf of a second writer", async () => {
    const { owner, editor, input, row, edit } = await saved();
    await expect(update.execute(editor, { ...edit, title: row.title })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await update.execute(owner, { ...edit, operationId: randomUUID(), title: "并发保存" });
    const before = state();
    await expect(create.execute(editor, { ...input, operationId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    for (const versions of [{ expectedVersion: 1 }, { expectedProjectVersion: 2 }])
      await expect(update.execute(editor, { ...edit, ...versions })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state()).toEqual(before);
  });

  it("does not treat an AI-accepted formal requirement as manual or skip the reason check", async () => {
    const { projectId, owner, editor } = fixture();
    const row = db.insert(schema.requirements).values({
      projectId, code: "REQ-001", title: "AI 来源", status: "confirmed",
      createdBy: editor.id, confirmedBy: editor.id, confirmedAt: new Date(),
    }).returning().get();
    db.insert(schema.projectEvents).values({
      projectId, targetType: "requirement", targetId: row.id, createdBy: editor.id,
      title: row.title, eventType: "requirement", actionType: "candidate.accepted",
      occurredAt: new Date(), uniqueKey: "requirement:" + row.id + ":v0",
    }).run();
    const args = { requirementId: row.id, projectId, expectedVersion: 0, expectedProjectVersion: 0,
      operationId: randomUUID(), stage: "原型设计", title: "新名称" };
    await expect(update.execute(editor, { ...args, changeReason: "有原因" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(update.execute(owner, { ...args, changeReason: "  " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state().revisions).toEqual([]);
    await update.execute(owner, { ...args, changeReason: "项目范围调整" });
    expect(state().revisions).toMatchObject([{ changedBy: owner.id, changeReason: "项目范围调整", revision: 1 }]);
  });

  it("rejects invalid data, actor or origin injection and disabled write paths before any mutation", async () => {
    const { editor, input, edit } = await saved();
    const before = state();
    for (const patch of [{ title: " " }, { title: "a".repeat(201) }, { stage: "未知" }, { stage: undefined },
      { actorId: editor.id }, { operationId: "bad" }, { expectedProjectVersion: -1 }, { priority: "high" }])
      await expect(create.execute(editor, { ...input, ...patch })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const patch of [{ title: undefined }, { isManual: true }, { changeReason: "a".repeat(1001) },
      { expectedVersion: 0.5 }, { expectedProjectVersion: undefined }, { status: "rejected" }, { stage: "未知" }])
      await expect(update.execute(editor, { ...edit, ...patch })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const key of ["featureProjectSpace", "featureProjectMemoryWrite"] as const) {
      Object.assign(env, { [key]: false });
      await expect(create.execute(editor, input)).rejects.toThrow();
      await expect(update.execute(editor, edit)).rejects.toThrow();
      Object.assign(env, { [key]: true });
    }
    expect(state()).toEqual(before);
  });

  it("cannot report a successful update if SQLite ignored its operation receipt", async () => {
    const { editor, edit } = await saved();
    const before = state();
    sqlite.exec("CREATE TRIGGER skip_receipt BEFORE INSERT ON project_events BEGIN SELECT RAISE(IGNORE); END");
    await expect(update.execute(editor, edit)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(state()).toEqual(before);
  });

  it("rolls back creation, changes, receipts and audit on outbox failure and permits a clean retry", async () => {
    const { editor, input, projectId } = fixture();
    const fail = () => sqlite.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'rollback'); END");
    const before = state();
    fail();
    await expect(create.execute(editor, input)).rejects.toThrow();
    expect(state()).toEqual(before);
    sqlite.exec("DROP TRIGGER fail_outbox");
    await create.execute(editor, input);
    const created = state();
    const args = { projectId, requirementId: created.requirements[0].id, operationId: randomUUID(),
      title: "回滚", stage: "程序开发", expectedProjectVersion: 1, expectedVersion: 0 };
    fail();
    await expect(update.execute(editor, args)).rejects.toThrow();
    expect(state()).toEqual(created);
    sqlite.exec("DROP TRIGGER fail_outbox");
    expect(await update.execute(editor, args)).toMatchObject({ result: { version: 1, projectVersion: 2, replayed: false } });
  });
});
