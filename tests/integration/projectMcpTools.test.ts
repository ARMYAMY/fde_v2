import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { migrateQuoteRetro } from "@db/quote-retro-schema";
import { projectQueryNames as names } from "../support/projectMcpQueries";
import { projectMcpTools } from "../../api/application/project/projectMcpTools";
import { createApp } from "../../api/app";
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { env } from "../../api/lib/env";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectPlan: true } };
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
const app = createApp();
const fileQueries = new Set(["get_project_file", "read_project_file"]);

function queryArgs(name: string, projectId: number) {
  if (name === "list_projects" || name === "list_my_tasks") return {};
  return fileQueries.has(name) ? { projectId, sourceDocumentId: 1 } : { projectId };
}

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteMemory(sqlite);
  migrateQuoteRetro(sqlite);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT project_mcp"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO project_mcp; RELEASE project_mcp");
  Object.assign(env, { featureProjectSpace: true, featureProjectPlan: true });
});
afterAll(() => { sqlite.close(); });

function account(username: string, role = "user") {
  const row = db.insert(schema.users).values({
    username, displayName: "成员-" + username, status: "approved", role,
    passwordHash: "never-in-results", email: "private@fixture.invalid",
  }).returning().get();
  const { id, displayName } = row;
  const api = appRouter.createCaller({
    user: { id, username, displayName, role }, req: new Request("http://fixture.invalid"), resHeaders: new Headers(),
  });
  return {
    id, api, person: { userId: id, name: displayName },
    issue: (scopes: ("quote" | "project:read")[] = ["project:read"]) =>
      api.quote.agentTokens.create({ name: "fixture-" + scopes.join("-"), scopes }),
  };
}

function fixture() {
  const owner = account("owner"), reader = account("reader"), outsider = account("other");
  const customer = db.insert(schema.customerGroups).values({
    name: "客户专用搜索词", normalizedName: "fixture",
  }).returning().get();
  const stage = db.insert(schema.stages).values({ name: "原型设计", stageType: "project" }).returning().get();
  const project = (code: string, name: string, accessLevel: string) =>
    db.insert(schema.projects).values({
      code, name, customerGroupId: customer.id, accessLevel, ownerUserId: owner.id,
      stageId: stage.id, isBlocked: 1,
      background: "背景", objective: "目标", scope: "范围", acceptance: "标准", currentSituation: "现状",
    }).returning().get().id;
  const internal = project("INT-01", "内部空间", "internal");
  const restricted = project("ABC-02", "交付_%计划", "restricted");
  const secret = project("SEC-03", "不可透露的项目", "confidential");
  const join = (projectId: number, userId: number, role: string) =>
    db.insert(schema.projectMembers).values({ projectId, userId, role, createdBy: owner.id }).returning().get().id;
  join(restricted, owner.id, "owner");
  const membership = join(restricted, reader.id, "observer");
  const clearance = join(secret, reader.id, "developer");
  return { owner, reader, outsider, internal, restricted, secret, membership, clearance, stage };
}

function rpc(token: string, method: string, params = {}) {
  return app.request("/api/mcp/rpc", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
}

async function discover(token: string) {
  const response = await rpc(token, "tools/list");
  expect(response.status).toBe(200);
  const body = await response.json() as { result: { tools: { name: string; inputSchema: unknown }[] } };
  return body.result.tools;
}

async function invoke(token: string, name: string, args = {}) {
  const response = await rpc(token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const { result } = await response.json() as { result: { isError: boolean; content: [{ text: string }] } };
  return result;
}

async function query(token: string, name: string, args = {}) {
  const result = await invoke(token, name, args);
  expect(result.isError).toBe(false);
  const text = result.content[0].text;
  expect(text).not.toContain(token);
  expect(text).not.toMatch(/never-in-results|private@fixture|passwordHash|accessLevel|canViewConfidential|tokenVersion|memoryRevision|capabilities|abilities|history|username/);
  return JSON.parse(text) as unknown;
}

async function denied(token: string, name: string, args = {}) {
  const result = await invoke(token, name, args);
  expect(result.isError).toBe(true);
  expect(result.content[0].text).not.toMatch(/不可透露|交付|背景|SELECT|never-in-results/);
  return result.content[0].text;
}

function businessSnapshot() {
  return {
    projects: db.select().from(schema.projects).all(),
    members: db.select().from(schema.projectMembers).all(),
    tasks: db.select().from(schema.projectPlanItems).all(),
    requirements: db.select().from(schema.requirements).all(),
    links: db.select().from(schema.projectTaskRequirementLinks).all(),
    collaborators: db.select().from(schema.projectTaskCollaborators).all(),
    states: db.select().from(schema.projectStateHistory).all(),
    events: db.select().from(schema.projectPlanItemEvents).all(),
  };
}

describe("project:read via MCP", () => {
  it("exports exactly twelve distinct project queries independently of the public allowlist", () => {
    expect(projectMcpTools.map(tool => tool.name)).toEqual(names);
    expect(new Set(projectMcpTools.map(tool => tool.name)).size).toBe(12);
    for (const tool of projectMcpTools) {
      expect(tool.requiredScope).toBe("project:read");
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("discovers exactly twelve scoped tools with strict schemas, without changing quote access", async () => {
    const { reader, restricted: projectId } = fixture();
    const { token } = await reader.issue();
    const tools = await discover(token);
    expect(tools.map(tool => tool.name)).toEqual(names);
    const rest = await app.request("/api/mcp/tools", { headers: { Authorization: "Bearer " + token } });
    expect(rest.status).toBe(200);
    expect(await rest.json()).toEqual({ tools });
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      if (tool.name === "list_projects" || tool.name === "list_my_tasks") continue;
      const required = fileQueries.has(tool.name) ? ["projectId", "sourceDocumentId"] : ["projectId"];
      expect(tool.inputSchema).toMatchObject({ required });
    }
    await denied(token, "list_quote_baselines");
    const quote = await reader.issue(["quote"]);
    const quoteNames = (await discover(quote.token)).map(t => t.name);
    expect(quoteNames.filter(name => names.includes(name))).toEqual([]);
    for (const name of names) await denied(quote.token, name, queryArgs(name, projectId));
    const both = await reader.issue(["project:read", "quote"]);
    expect((await invoke(both.token, "list_quote_baselines")).isError).toBe(false);
    expect(await query(both.token, "get_project", { projectId })).toMatchObject({ id: projectId });
  });

  it("keeps historical quote-only tokens out of all twelve registered queries", async () => {
    const { reader, restricted: projectId } = fixture();
    const token = "fde_pat_" + "x".repeat(43);
    sqlite.prepare(`INSERT INTO quote_agent_tokens(user_id,name,token_hash,prefix,token_version)
      SELECT id,'legacy',?,?,token_version FROM users WHERE id=?`)
      .run(createHash("sha256").update(token).digest("hex"), token.slice(0, 16) + "…", reader.id);
    const visible = (await discover(token)).map(tool => tool.name);
    expect(visible).toContain("list_quote_baselines");
    expect(visible.filter(name => names.includes(name))).toEqual([]);
    for (const name of names) await denied(token, name, queryArgs(name, projectId));
    const events = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation")).all()
      .filter(row => row.actorUserId === reader.id && row.afterJson?.outcome === "denied");
    expect(events.map(row => row.afterJson?.tool).sort()).toEqual([...names].sort());
  });

  it("adds only the independent download tool when enabled and restores the query list when disabled", async () => {
    const { reader } = fixture();
    const { token } = await reader.issue();
    const quote = await reader.issue(["quote"]);
    const list = async (pat: string) => (await discover(pat)).map(tool => tool.name);
    const previous = env.featureProjectMcpDownload;
    try {
      env.featureProjectMcpDownload = true;
      expect(await list(token)).toEqual([...names, "download_project_file"]);
      expect(await list(quote.token)).not.toContain("download_project_file");
      env.featureProjectMcpDownload = false;
      expect(await list(token)).toEqual(names);
    } finally {
      env.featureProjectMcpDownload = previous;
    }
  });

  it("rejects unregistered writes and queries as unknown before dispatch, even with project:read", async () => {
    const { reader, restricted: projectId } = fixture();
    const { token, id } = await reader.issue();
    const pending = ["create_project", "update_project_task", "list_project_secrets"];
    for (const name of pending) await denied(token, name, { projectId });
    const events = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation")).all()
      .filter(row => row.entityId === id && row.actorUserId === reader.id);
    expect(events.map(row => row.afterJson)).toEqual(
      pending.map(() => ({ transport: "rpc", tool: "unknown", outcome: "denied" }))
    );
  });

  it("attributes real project calls to the authenticated member and PAT without logging results", async () => {
    const { reader, restricted: projectId } = fixture();
    const { token, id } = await reader.issue();
    await query(token, "get_project", { projectId });
    await denied(token, "list_quote_baselines");
    const events = sqlite.prepare(`SELECT id, after_json FROM audit_logs
      WHERE actor_user_id=? AND entity_id=? AND action='mcp.operation' ORDER BY id`)
      .all(reader.id, id) as { id: number; after_json: string }[];
    expect(events.map(event => JSON.parse(event.after_json))).toEqual([
      { transport: "rpc", tool: "get_project", outcome: "started" },
      { transport: "rpc", tool: "get_project", outcome: "success", operationId: events[0]?.id },
      { transport: "rpc", tool: "list_quote_baselines", outcome: "denied" },
    ]);
  });

  it("matches name or code literally, applies participation and access before pagination", async () => {
    const { owner, reader, outsider, internal, restricted, secret, stage } = fixture();
    const { token } = await reader.issue();
    const visible = {
      id: restricted, code: "ABC-02", name: "交付_%计划", owner: owner.person,
      status: "active", isBlocked: true, stageId: stage.id, stageName: stage.name,
      members: [owner.person, reader.person],
    };
    expect(await query(token, "list_projects", { limit: 1 })).toEqual({ items: [visible], nextCursor: restricted });
    expect(await query(token, "list_projects", { limit: 1, cursor: restricted })).toEqual({
      items: [expect.objectContaining({ id: internal })], nextCursor: null,
    });
    for (const filter of [{ scope: "mine" }, { search: " 交付 " }, { search: "abc-" }, { search: "_%" }])
      expect(await query(token, "list_projects", filter)).toEqual({ items: [visible], nextCursor: null });
    for (const search of ["客户专用搜索词", "不可透露", "SEC-", "没有此项目"])
      expect(await query(token, "list_projects", { search })).toEqual({ items: [], nextCursor: null });
    const other = await outsider.issue();
    expect(await query(other.token, "list_projects", { scope: "mine" })).toEqual({ items: [], nextCursor: null });
    expect(await query(other.token, "list_projects")).toEqual({
      items: [expect.objectContaining({ id: internal })], nextCursor: null,
    });
    const own = await owner.issue();
    expect(await query(own.token, "list_projects", { scope: "mine" })).toMatchObject({
      items: [{ id: secret }, { id: restricted }, { id: internal }],
    });
    const admin = await account("admin", "admin").issue();
    expect(await query(admin.token, "get_project", { projectId: secret })).toMatchObject({ id: secret });
    expect(await query(admin.token, "list_projects", { scope: "mine" })).toEqual({ items: [], nextCursor: null });
  });

  it("rechecks the same PAT after removal, confidential grant changes, revocation and account disable", async () => {
    const { reader, outsider, restricted, secret, membership, clearance } = fixture();
    const { token, id } = await reader.issue();
    const other = await outsider.issue();
    for (const name of ["get_project", "list_project_tasks"]) {
      await query(token, name, { projectId: restricted });
      expect(await denied(other.token, name, { projectId: restricted }))
        .toEqual(await denied(other.token, name, { projectId: 99999 }));
      await denied(token, name, { projectId: secret });
    }
    db.update(schema.projectMembers).set({ canViewConfidential: 1 }).where(eq(schema.projectMembers.id, clearance)).run();
    for (const name of ["get_project", "list_project_tasks"]) await query(token, name, { projectId: secret });
    db.update(schema.projectMembers).set({ canViewConfidential: 0 }).where(eq(schema.projectMembers.id, clearance)).run();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.id, membership)).run();
    for (const projectId of [restricted, secret]) {
      await denied(token, "get_project", { projectId });
      await denied(token, "list_project_tasks", { projectId });
    }
    expect(await query(token, "list_projects", { scope: "mine" })).toEqual({ items: [], nextCursor: null });
    expect(await reader.api.quote.agentTokens.revoke({ id })).toEqual({ revoked: true });
    expect((await rpc(token, "tools/call", { name: "list_projects" })).status).toBe(401);
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, outsider.id)).run();
    expect((await rpc(other.token, "tools/list")).status).toBe(401);
  });

  it("rejects invalid IDs, unknown fields, identity injection and disabled feature paths", async () => {
    const { reader, owner, restricted: projectId } = fixture();
    const { token } = await reader.issue();
    for (const args of [{}, { projectId: "1" }, { projectId: 0 }, { projectId: 1.5 },
      { projectId: Number.MAX_SAFE_INTEGER + 1 }, { projectId, userId: owner.id }, { projectId, role: "admin" },
      { projectId, token: "fixture" }]) {
      await denied(token, "get_project", args);
      await denied(token, "list_project_tasks", args);
    }
    for (const args of [{ search: " " }, { search: "a".repeat(101) }, { limit: 51 }, { limit: 0 },
      { cursor: -1 }, { scope: "admin" }, { operatorId: owner.id }, { accessLevel: "confidential" }])
      await denied(token, "list_projects", args);
    await denied(token, "list_project_tasks", { projectId, status: "active" });
    Object.assign(env, { featureProjectPlan: false });
    await denied(token, "list_project_tasks", { projectId });
    await query(token, "get_project", { projectId });
    Object.assign(env, { featureProjectPlan: true, featureProjectSpace: false });
    for (const name of names) await denied(token, name, queryArgs(name, projectId));
  });

  it("matches workbench overview and task data, excludes deleted and foreign rows, and makes no business writes", async () => {
    const { owner, reader, internal, restricted: projectId, secret } = fixture();
    const { token } = await reader.issue();
    expect(await query(token, "list_project_tasks", { projectId: internal }))
      .toEqual({ projectId: internal, items: [], nextCursor: null });

    const createdBy = owner.id;
    const task = (code: string, changes: Partial<typeof schema.projectPlanItems.$inferInsert> = {}) =>
      db.insert(schema.projectPlanItems).values({
        projectId, itemType: "task", code, title: code, createdBy, ...changes,
      }).returning().get().id;
    const id = task("T1", {
      title: "确认方案", status: "blocked", ownerUserId: owner.id, blockerNote: "待确认",
      plannedStartDate: "2026-12-21", plannedEndDate: "2026-12-24", notes: "第一行\n第二行",
    });
    const completed = task("T2", { status: "done" });
    task("阶段行", { itemType: "phase" });
    task("已删除", { deletedAt: new Date() });
    task("其他项目任务", { projectId: secret });
    db.insert(schema.projectTaskCollaborators).values({ projectId, taskId: id, userId: reader.id, createdBy }).run();
    const link = (code: string, target: number, deletedAt: Date | null = null) => {
      const requirement = db.insert(schema.requirements).values({
        projectId: target, code, title: "需求" + code, createdBy, deletedAt,
      }).returning().get();
      db.insert(schema.projectTaskRequirementLinks).values({
        projectId, taskId: id, requirementId: requirement.id, createdBy,
      }).run();
      return { id: requirement.id, title: requirement.title, code };
    };
    const b = link("B", projectId), a = link("A", projectId);
    link("回收", projectId, new Date());
    link("其他项目需求", secret);

    const overview = await reader.api.project.getOverview({ projectId });
    const plan = await reader.api.projectPlan.list({ projectId });
    const formalTask = plan.unassignedTasks.find(t => t.id === id)!;
    const before = businessSnapshot();
    const expected = {
      id, code: "T1", title: formalTask.title, status: "blocked",
      owner: { userId: formalTask.ownerUserId, name: formalTask.ownerName },
      requirements: [a, b], collaborators: [reader.person],
      plannedStartDate: formalTask.plannedStartDate, plannedEndDate: formalTask.plannedEndDate,
      blockerNote: formalTask.blockerNote, notes: formalTask.notes,
    };
    expect(formalTask.requirements.map(r => r.id)).toEqual([a.id, b.id]);
    expect(formalTask.collaborators.map(c => c.userId)).toEqual([reader.id]);
    const list = await query(token, "list_projects", { search: "交付" });
    expect(list).toMatchObject({ items: [{ id: projectId }] });
    expect(await query(token, "get_project", { projectId })).toEqual({
      id: projectId, code: overview.project.code, name: overview.project.name,
      status: overview.project.status, isBlocked: true,
      stageId: overview.project.stageId, stageName: overview.stageName, owner: owner.person,
      members: [owner.person, reader.person], background: "背景", objective: "目标",
      scope: "范围", acceptance: "标准", currentSituation: "现状", counts: overview.counts,
    });
    expect(overview.counts.projectTasks).toMatchObject({ total: 2, blocked: 1 });
    expect(await query(token, "list_project_tasks", { projectId, limit: 1 })).toEqual({
      projectId, items: [expect.objectContaining({ id: completed, owner: null, collaborators: [], requirements: [] })],
      nextCursor: completed,
    });
    for (const args of [{ cursor: completed }, { status: "blocked", limit: 1 }])
      expect(await query(token, "list_project_tasks", { projectId, ...args }))
        .toEqual({ projectId, items: [expected], nextCursor: null });
    expect(await query(token, "list_project_tasks", { projectId, status: "in_progress" }))
      .toEqual({ projectId, items: [], nextCursor: null });
    expect(businessSnapshot()).toEqual(before);
    db.update(schema.projectPlanItems).set({ status: "done", notes: "已处理" }).where(eq(schema.projectPlanItems.id, id)).run();
    expect(await query(token, "list_project_tasks", { projectId, status: "done" }))
      .toMatchObject({ items: [{ id: completed }, { id, notes: "已处理" }] });
    expect(await query(token, "get_project", { projectId })).toMatchObject({ counts: { projectTasks: { blocked: 0 } } });
  });
});
