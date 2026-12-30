import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { SessionUser } from "../../api/context";
import { projectTools } from "../../api/application/mcp/projectTools";
import {
  projectMcpKeyItemReadTools as reads,
  projectMcpOverviewWriteTools as writes,
} from "../../api/application/project/mcp/projectWrites";
import { projectRouter } from "../../api/routers/project";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { env } from "../../api/lib/env";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true } };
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

const db = getDb();
const sqlite = getSqliteClient();
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT mcp_overview"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO mcp_overview; RELEASE mcp_overview");
  Object.assign(env, { featureProjectSpace: true });
});
afterAll(() => { sqlite.close(); });

function account(username: string): SessionUser {
  const { id, role, displayName } = db.insert(schema.users).values({
    username, displayName: username, status: "approved", role: "user", passwordHash: "fixture-only",
  }).returning().get();
  return { id, username, displayName, role };
}

function fixture() {
  const owner = account("owner"), editor = account("editor"), reader = account("observer");
  const customer = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "fixture" }).returning().get();
  const stage = db.insert(schema.stages).values({ name: "原型设计", stageType: "project" }).returning().get();
  const projectId = db.insert(schema.projects).values({
    code: "MCP-421", name: "合成项目", businessType: "project", customerGroupId: customer.id,
    accessLevel: "restricted", ownerUserId: owner.id, stageId: stage.id,
    background: "背景", objective: "目标", scope: "范围", acceptance: "标准", currentSituation: "现状",
  }).returning().get().id;
  const join = (userId: number, role: string) => db.insert(schema.projectMembers)
    .values({ projectId, userId, role, createdBy: owner.id }).returning().get().id;
  join(owner.id, "owner");
  join(reader.id, "observer");
  const membership = join(editor.id, "developer");
  const workbench = projectRouter.createCaller({
    user: reader, req: new Request("https://fixture.invalid"), resHeaders: new Headers(),
  });
  return { owner, reader, editor, projectId, membership, workbench, stageId: stage.id };
}

function state() {
  return {
    project: db.select().from(schema.projects).get(),
    items: db.select().from(schema.projectKeyItems).all(),
    history: db.select().from(schema.projectStateHistory).all(),
    audits: db.select().from(schema.auditLogs).all(),
    outbox: db.select().from(schema.domainOutbox).all(),
  };
}

function call(name: string, user: SessionUser, args: Record<string, unknown>) {
  return [...writes, ...reads].find(tool => tool.name === name)!.execute(user, args);
}

const denied = { code: expect.stringMatching(/^(FORBIDDEN|NOT_FOUND|UNAUTHORIZED)$/) };
const conflict = { code: "CONFLICT" };
const overview = "update_project_overview";
const stage = "change_project_stage";
const status = "change_project_status";
const create = "create_project_key_item";
const edit = "update_project_key_item";
const list = "list_project_key_items";

describe("项目 MCP 总览与关键事项（隔离调用，不开放公共写入）", () => {
  it("分离读写权限，公共清单未注册，项目关闭后两类操作均拒绝", async () => {
    expect(writes.map(t => t.name).sort()).toEqual([overview, stage, status, create, edit].sort());
    expect(writes.every(t => t.requiredScope === "project:write")).toBe(true);
    expect(reads).toMatchObject([{ name: list, requiredScope: "project:read" }]);
    for (const tool of [...writes, ...reads]) expect(projectTools.map(t => t.name)).not.toContain(tool.name);
    const { owner, projectId } = fixture();
    Object.assign(env, { featureProjectSpace: false });
    await expect(call(list, owner, { projectId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(call(create, owner, { projectId, operationId: randomUUID(), text: "待办" }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(state().items).toHaveLength(0);
  });

  it("拒绝冒充操作者、越界字段和空补丁，不能借总览工具修改项目权限或成员", async () => {
    const { owner, editor, projectId } = fixture();
    const input = { projectId, operationId: randomUUID(), expectedVersion: 0 };
    const before = state();
    for (const extra of [{ actorId: owner.id }, { role: "admin" }, { ownerUserId: editor.id },
      { accessLevel: "internal" }, { name: "改名" }, { currentSituation: "修改现状" }, { status: "archived" }]) {
      await expect(call(overview, editor, { ...input, objective: "目标二", ...extra }))
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(call(overview, editor, input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state()).toEqual(before);
  });

  it("只写指定字段，另一成员能回读，后续编辑后重试仍返回原始回执", async () => {
    const { projectId, editor, owner, workbench } = fixture();
    const input = { projectId, operationId: randomUUID(), expectedVersion: 0, objective: "目标二" };
    const first = await call(overview, editor, input);
    expect(first).toMatchObject({
      ok: true, projectId, operationId: input.operationId,
      result: {
        actorId: editor.id, savedAt: expect.anything(), replayed: false, projectVersion: 1,
        before: { objective: "目标", version: 0 }, after: { objective: "目标二", version: 1 },
      },
    });
    expect(JSON.stringify(first)).not.toMatch(/background|currentSituation|fingerprint|mcpOverview/);
    expect((await workbench.get({ projectId })).project).toMatchObject({
      objective: "目标二", background: "背景", scope: "范围", acceptance: "标准", currentSituation: "现状", version: 1,
    });
    await call(overview, owner, {
      projectId, operationId: randomUUID(), expectedVersion: 1,
      background: "背景二", objective: "目标三", scope: "范围二", acceptance: "标准二",
    });
    const saved = state();
    expect(first).toMatchObject({ result: { savedAt: saved.audits[0].createdAt?.toISOString() } });
    expect(saved.audits[0]).toMatchObject({
      actorUserId: editor.id, createdAt: expect.any(Date), beforeJson: { objective: "目标" },
      afterJson: { objective: "目标二", version: 1 },
    });
    await expect(call(overview, editor, input)).resolves.toMatchObject({
      result: { replayed: true, projectVersion: 1, currentProjectVersion: 2, after: { objective: "目标二", version: 1 } },
    });
    await expect(call(overview, owner, input)).rejects.toMatchObject(conflict);
    await expect(call(overview, editor, { ...input, expectedVersion: 2, objective: "篡改" })).rejects.toMatchObject(conflict);
    expect(state()).toEqual(saved);
    expect(saved.project).toMatchObject({ objective: "目标三", background: "背景二", scope: "范围二", acceptance: "标准二" });
  });

  it("沿用工作台字数与清空规则，规范化后同一请求复用回执", async () => {
    const { owner, projectId } = fixture();
    const input = { projectId, expectedVersion: 0, operationId: randomUUID() };
    const text = "词".repeat(499) + "🧭";
    await expect(call(overview, owner, { ...input, scope: text + " " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(call(create, owner, { projectId, operationId: input.operationId, text: "词".repeat(201) }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(call(overview, owner, { ...input, scope: text, background: null, objective: "  开发  " }))
      .resolves.toMatchObject({ result: { after: { scope: text, background: null, objective: "开发" } } });
    await expect(call(overview, owner, { ...input, objective: "开发", background: null, scope: text }))
      .resolves.toMatchObject({ result: { replayed: true } });
    expect(state().project).toMatchObject({ acceptance: "标准", version: 1 });
    expect(state().audits).toHaveLength(1);
  });

  it("两名编辑者同版本提交只成功一次，失败者不能覆盖或留下审计", async () => {
    const { owner, editor, projectId } = fixture();
    const results = await Promise.allSettled([owner, editor].map(user => call(overview, user, {
      projectId, expectedVersion: 0, operationId: randomUUID(), background: user.username,
    })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: conflict });
    expect(state().audits).toHaveLength(1);
    expect(state().outbox).toHaveLength(1);
    expect(state().project?.version).toBe(1);
  });

  it("阶段匹配真实字典，保留理由和操作人，状态管理限定负责人且仅进行中可受阻", async () => {
    const { owner, editor, projectId, stageId } = fixture();
    const input = { projectId, expectedVersion: 0, operationId: randomUUID(), reason: "交付确认" };
    const wrong = db.insert(schema.stages).values({ name: "商机", stageType: "opportunity" }).returning().get();
    await expect(call(stage, owner, { ...input, stageId: wrong.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(call(stage, owner, { ...input, stageId: null })).resolves.toMatchObject({
      result: { before: { stageId }, after: { stageId: null, version: 1 } },
    });
    expect(state().history).toMatchObject([{ changedBy: owner.id, reason: input.reason, changeType: "stage_changed" }]);
    const block = { ...input, operationId: randomUUID(), expectedVersion: 1, status: "blocked" };
    await expect(call(status, editor, block)).rejects.toMatchObject(denied);
    await call(status, owner, block);
    expect(state().project).toMatchObject({ isBlocked: 1, status: "active", version: 2 });
    await call(status, owner, { ...block, operationId: randomUUID(), expectedVersion: 2, status: "on_hold" });
    await expect(call(status, owner, { ...block, operationId: randomUUID(), expectedVersion: 3 }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state().project).toMatchObject({ isBlocked: 0, status: "on_hold", version: 3 });
    await expect(call(stage, editor, { ...input, operationId: randomUUID(), expectedVersion: 3, stageId }))
      .resolves.toMatchObject({ result: { before: { stageId: null }, after: { stageId, version: 4 } } });
  });

  it("受限项目拒绝外人，只读成员不能写，机密授权及离组变化同时约束查询、写入与回执", async () => {
    const { projectId, reader, editor, membership } = fixture();
    const input = { projectId, operationId: randomUUID(), text: "仅项目内可见" };
    await expect(call(list, account("outsider"), { projectId })).rejects.toMatchObject(denied);
    await expect(call(create, reader, input)).rejects.toMatchObject(denied);
    await expect(call(overview, reader, { projectId, operationId: randomUUID(), expectedVersion: 0, objective: "越权" }))
      .rejects.toMatchObject(denied);
    db.update(schema.projects).set({ accessLevel: "confidential" }).where(eq(schema.projects.id, projectId)).run();
    await expect(call(create, editor, input)).rejects.toMatchObject(denied);
    const member = eq(schema.projectMembers.id, membership);
    db.update(schema.projectMembers).set({ canViewConfidential: 1 }).where(member).run();
    await call(create, editor, input);
    await expect(call(list, editor, { projectId })).resolves.toMatchObject({ items: [{ text: input.text }] });
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(member).run();
    const saved = state();
    await expect(call(list, editor, { projectId })).rejects.toMatchObject(denied);
    await expect(call(create, editor, input)).rejects.toMatchObject(denied);
    await expect(call(create, editor, { ...input, operationId: randomUUID() })).rejects.toMatchObject(denied);
    expect(state()).toEqual(saved);
  });

  it("关键事项以操作号稳定创建，编辑使用条目版本，丢响应或重放不得复制或回写旧值", async () => {
    const { editor, owner, reader, projectId, workbench } = fixture();
    const key = randomUUID();
    const input = { projectId, operationId: key, text: "原事项" };
    await expect(call(create, editor, input)).resolves.toMatchObject({
      result: { before: null, after: { key, text: input.text, version: 0 }, projectVersion: 1 },
    });
    await expect(call(create, editor, input)).resolves.toMatchObject({ result: { replayed: true } });
    await expect(call(create, editor, { ...input, text: "另一项" })).rejects.toMatchObject(conflict);
    const change = { projectId, key, operationId: randomUUID(), text: "新事项", expectedVersion: 0 };
    await expect(call(edit, reader, change)).rejects.toMatchObject(denied);
    await call(edit, owner, change);
    const saved = state();
    await expect(call(edit, owner, change)).resolves.toMatchObject({ result: { replayed: true } });
    await expect(call(edit, editor, { ...change, operationId: randomUUID() })).rejects.toMatchObject(conflict);
    await expect(call(create, editor, input)).resolves.toMatchObject({ result: { replayed: true } });
    expect(state()).toEqual(saved);
    expect(saved.audits).toHaveLength(2);
    expect(saved.outbox).toHaveLength(2);
    const items = [{ key, text: change.text, version: 1 }];
    await expect(call(list, reader, { projectId })).resolves.toEqual({ projectId, projectVersion: 2, items });
    await expect(workbench.listKeyItems({ projectId })).resolves.toMatchObject(items);

    const ownerApi = projectRouter.createCaller({
      user: owner, req: new Request("https://fixture.invalid"), resHeaders: new Headers(),
    });
    await ownerApi.deleteKeyItem({ projectId, key, operationId: randomUUID(), expectedVersion: 1 });
    const deleted = state();
    await expect(call(create, editor, input)).rejects.toMatchObject(conflict);
    await expect(call(edit, owner, change)).rejects.toMatchObject(conflict);
    expect(state()).toEqual(deleted);
    await expect(call(list, reader, { projectId })).resolves.toMatchObject({ items: [] });
  });

  it("从原型设计进入程序开发，成员从工作台看到实际阶段，重试不重复写历史", async () => {
    const { projectId, stageId, editor, workbench } = fixture();
    const next = db.insert(schema.stages).values({ name: "程序开发", stageType: "project" }).returning().get();
    const input = { projectId, expectedVersion: 0, operationId: randomUUID(), stageId: next.id, reason: "原型已确认" };
    await expect(call(stage, editor, input)).resolves.toMatchObject({
      result: { before: { stageId, version: 0 }, after: { stageId: next.id, version: 1 } },
    });
    await expect(workbench.get({ projectId })).resolves.toMatchObject({
      project: { stageId: next.id, version: 1 }, stageName: "程序开发",
    });
    await expect(call(stage, editor, input)).resolves.toMatchObject({ result: { replayed: true } });
    await expect(call(stage, editor, { ...input, operationId: randomUUID() })).rejects.toMatchObject(conflict);
    expect(state().history).toHaveLength(1);
    expect(state().outbox).toHaveLength(1);
  });

  it("同状态确认保留回执，旧版本不能借此绕过冲突，解除受阻只变更一次", async () => {
    const { owner, projectId } = fixture();
    const input = { projectId, expectedVersion: 0, operationId: randomUUID(), reason: "确认进度", status: "active" };
    await expect(call(status, owner, input)).resolves.toMatchObject({
      result: { action: "project.status_unchanged", projectVersion: 0, replayed: false },
    });
    await expect(call(status, owner, input)).resolves.toMatchObject({ result: { replayed: true } });
    expect(state()).toMatchObject({ history: [], outbox: [], project: { version: 0 } });
    await call(status, owner, { ...input, operationId: randomUUID(), status: "blocked" });
    await expect(call(status, owner, { ...input, operationId: randomUUID() })).rejects.toMatchObject(conflict);
    const resume = { ...input, operationId: randomUUID(), expectedVersion: 1 };
    await call(status, owner, resume);
    await expect(call(status, owner, resume)).resolves.toMatchObject({
      result: { replayed: true, after: { version: 2, status: "active", isBlocked: 0 } },
    });
    await expect(call(status, owner, { ...input, operationId: randomUUID() })).rejects.toMatchObject(conflict);
    expect(state().history).toHaveLength(2);
    expect(state().audits).toHaveLength(3);
  });

  it("原账号被停用、强制改密或角色变化后不可读取旧回执或发起写入", async () => {
    const { owner, projectId } = fixture();
    const input = { projectId, expectedVersion: 0, operationId: randomUUID(), objective: "核实权限" };
    await call(overview, owner, input);
    const saved = state();
    for (const change of [
      { status: "disabled" }, { status: "approved", mustChangePassword: true },
      { role: "admin", mustChangePassword: false },
    ]) {
      db.update(schema.users).set(change).where(eq(schema.users.id, owner.id)).run();
      await expect(call(overview, owner, input)).rejects.toMatchObject(denied);
      await expect(call(list, owner, { projectId })).rejects.toMatchObject(denied);
      await expect(call(create, owner, { projectId, text: "拒绝", operationId: randomUUID() }))
        .rejects.toMatchObject(denied);
    }
    expect(state()).toEqual(saved);
  });

  it("同一操作号不能跨项目重用，事项 key 也不得跨项目编辑", async () => {
    const { owner, projectId } = fixture();
    const first = state().project!;
    const other = db.insert(schema.projects).values({
      customerGroupId: first.customerGroupId, ownerUserId: owner.id, name: "第二项目",
      businessType: "project", code: "MCP-421-B", accessLevel: "internal",
    }).returning().get();
    db.insert(schema.projectMembers).values({
      projectId: other.id, userId: owner.id, role: "owner", createdBy: owner.id,
    }).run();
    const input = { projectId, operationId: randomUUID(), text: "第一项目的关键事项" };
    await call(create, owner, input);
    await expect(call(create, owner, { ...input, projectId: other.id })).rejects.toMatchObject(conflict);
    await expect(call(edit, owner, {
      projectId: other.id, operationId: randomUUID(), key: input.operationId, text: "换项目", expectedVersion: 0,
    })).rejects.toMatchObject(denied);
    await expect(call(list, owner, { projectId: other.id })).resolves.toMatchObject({ projectVersion: 0, items: [] });
    expect(state().items).toMatchObject([{ projectId, text: input.text }]);
  });

  it("已有工作台事项即使标识和内容一致也不能冒充 MCP 成功回执", async () => {
    const { owner, projectId } = fixture();
    const api = projectRouter.createCaller({
      user: owner, req: new Request("https://fixture.invalid"), resHeaders: new Headers(),
    });
    const key = randomUUID();
    const text = "原工作台事项";
    await api.createKeyItem({ projectId, key, text });
    const saved = state();
    await expect(call(create, owner, { projectId, operationId: key, text })).rejects.toMatchObject(conflict);
    expect(state()).toEqual(saved);
  });

  it("Outbox 末端异常回滚阶段、历史、审计和事项，原操作重试仍是首次成功", async () => {
    const { owner, projectId } = fixture();
    const before = state();
    const transition = { projectId, operationId: randomUUID(), expectedVersion: 0, stageId: null, reason: "阶段待定" };
    const item = { projectId, operationId: randomUUID(), text: "合成事项" };
    sqlite.exec("CREATE TRIGGER fail_event BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT,'fixture'); END");
    await expect(call(stage, owner, transition)).rejects.toThrow();
    await expect(call(create, owner, item)).rejects.toThrow();
    expect(state()).toEqual(before);
    sqlite.exec("DROP TRIGGER fail_event");
    await expect(call(stage, owner, transition)).resolves.toMatchObject({ result: { replayed: false } });
    await expect(call(create, owner, item)).resolves.toMatchObject({ result: { replayed: false } });
    expect(state().audits).toHaveLength(2);
    expect(state().outbox).toHaveLength(2);
  });
});
