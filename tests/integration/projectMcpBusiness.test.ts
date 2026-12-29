import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { accessRequestSchema } from "@db/access-request-schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { migrateQuoteRetro } from "@db/quote-retro-schema";
import { countProjectRisks } from "@db/repositories/project-risk/riskQueries";
import { projectQueryNames } from "../support/projectMcpQueries";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAgentToken, revokeAgentToken } from "../../api/services/quoteAgentService";
import { env } from "../../api/lib/env";
import { isTaskOverdue, localPlanDate } from "../../domain/project/planTiming";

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

vi.mock("../../api/application/mcp/projectTools", () => import("../support/projectMcpQueries"));

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const mine = "list_my_tasks", requirements = "list_project_requirements", risks = "list_project_risks";
const names = [mine, requirements, risks];
const empty = { items: [], nextCursor: null };

beforeAll(async () => {
  const blank = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(blank, current)) sqlite.exec(statement);
  sqlite.exec(accessRequestSchema);
  migrateQuoteMemory(sqlite);
  migrateQuoteRetro(sqlite);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT business_mcp"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO business_mcp; RELEASE business_mcp");
  Object.assign(env, { featureProjectSpace: true, featureProjectPlan: true });
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const account = (username: string) => {
    const { id, displayName } = db.insert(schema.users).values({
      username, displayName: "成员-" + username, role: "user", status: "approved",
      passwordHash: "private-fixture", email: "member@fixture.invalid",
    }).returning().get();
    return { id, person: { userId: id, name: displayName }, pat: issueAgentToken(id, username, ["project:read"]) };
  };
  const owner = account("owner"), reader = account("reader"), createdBy = owner.id;
  const customerGroupId = db.insert(schema.customerGroups).values({ name: "测试", normalizedName: "fixture" }).returning().get().id;
  const project = (code: string, accessLevel: string) => db.insert(schema.projects).values({
    code, name: "项目" + code, accessLevel, ownerUserId: createdBy, customerGroupId,
  }).returning().get().id;
  const internal = project("I", "internal"), projectId = project("R", "restricted"), secret = project("S", "confidential");
  const join = (id: number, userId: number, role: string) => db.insert(schema.projectMembers)
    .values({ projectId: id, userId, role, createdBy }).returning().get().id;
  for (const id of [projectId, internal]) join(id, owner.id, "owner");
  const membership = join(projectId, reader.id, "observer");
  const clearance = join(secret, reader.id, "developer");
  const internalMember = join(internal, reader.id, "developer");
  const task = (code: string, changes: Partial<typeof schema.projectPlanItems.$inferInsert> = {}) =>
    db.insert(schema.projectPlanItems).values({
      projectId, itemType: "task", code, title: "任务" + code, createdBy, ownerUserId: reader.id, ...changes,
    }).returning().get().id;
  const collaborate = (taskId: number, id = projectId) => db.insert(schema.projectTaskCollaborators)
    .values({ projectId: id, taskId, userId: reader.id, createdBy }).run();
  const requirement = (code: string, changes: Partial<typeof schema.requirements.$inferInsert> = {}) =>
    db.insert(schema.requirements).values({ projectId, code, title: "需求" + code, createdBy, ...changes }).returning().get().id;
  const link = (taskId: number, requirementId: number, id = projectId) =>
    db.insert(schema.projectTaskRequirementLinks).values({ projectId: id, taskId, requirementId, createdBy }).run();
  const risk = (code: string, changes: Partial<typeof schema.projectRisks.$inferInsert> = {}) =>
    db.insert(schema.projectRisks).values({ projectId, code, description: "风险" + code, createdBy, ...changes }).returning().get().id;
  return { owner, reader, token: reader.pat.token, internal, projectId, secret, membership, clearance, internalMember,
    customerGroupId, task, collaborate, requirement, link, risk };
}

function rpc(token: string, method: string, params = {}) {
  return app.request("/api/mcp/rpc", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
}

async function call(token: string, name: string, args = {}, error = false) {
  const response = await rpc(token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const { result } = await response.json() as { result: { isError: boolean; content: [{ text: string }] } };
  expect(result.isError, name).toBe(error);
  const text = result.content[0].text;
  expect(text).not.toContain(token);
  if (error) expect(text).not.toContain("合成笔记正文");
  expect(text).not.toMatch(/private-fixture|@fixture|passwordHash|accessLevel|tokenVersion|username|SELECT|禁止外泄/);
  return text;
}

async function query(token: string, name: string, args = {}) {
  return JSON.parse(await call(token, name, args)) as unknown;
}

function denied(token: string, name: string, args = {}) {
  return call(token, name, args, true);
}

function businessSnapshot() {
  return [
    db.select().from(schema.projects).all(), db.select().from(schema.projectMembers).all(),
    db.select().from(schema.projectPlanItems).all(), db.select().from(schema.projectTaskCollaborators).all(),
    db.select().from(schema.requirements).all(), db.select().from(schema.projectTaskRequirementLinks).all(),
    db.select().from(schema.projectRisks).all(), db.select().from(schema.projectRiskCollaborators).all(),
    db.select().from(schema.sourceDocuments).all(),
    db.select().from(schema.projectEvents).all(), db.select().from(schema.projectPlanItemEvents).all(),
  ];
}

describe("project:read business queries through the MCP registry", () => {
  it("discovers both batches, limits scopes, audits metadata and leaves business records unchanged", async () => {
    const { reader, token, task, requirement, link, risk, projectId } = fixture();
    link(task("T", { notes: "审计不留正文" }), requirement("R"));
    risk("R");
    const before = businessSnapshot();
    const list = await rpc(token, "tools/list");
    const { result } = await list.json() as { result: { tools: { name: string; inputSchema: unknown }[] } };
    expect(result.tools.map(tool => tool.name)).toEqual(projectQueryNames);
    for (const tool of result.tools) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(await query(token, "list_projects")).toMatchObject({ items: [{ id: projectId }, { code: "I" }] });
    expect(await query(token, "get_project", { projectId })).toMatchObject({ id: projectId });
    expect(await query(token, "list_project_tasks", { projectId })).toMatchObject({ items: [{ code: "T" }] });
    const quote = issueAgentToken(reader.id, "quote", ["quote"]);
    for (const name of names) {
      expect(await query(token, name, { projectId })).toMatchObject({ items: [{ id: expect.any(Number) }] });
      await denied(quote.token, name, { projectId });
      const rows = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation")).all()
        .filter(row => row.afterJson?.tool === name).sort((a, b) => a.id - b.id);
      const meta = { actorUserId: reader.id, source: "agent", entityId: reader.pat.id };
      expect(rows).toMatchObject([
        { ...meta, afterJson: { transport: "rpc", outcome: "started" } },
        { ...meta, afterJson: { outcome: "success", operationId: rows[0].id } },
        { ...meta, entityId: quote.id, afterJson: { outcome: "denied" } },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/审计不留正文|projectId|arguments/);
      expect(JSON.stringify(rows)).not.toContain(token);
    }
    expect(businessSnapshot()).toEqual(before);
    expect(revokeAgentToken(reader.id, reader.pat.id)).toBe(true);
    expect((await rpc(token, "tools/call", { name: mine })).status).toBe(401);
  });

  it("reads one restricted project across all twelve queries and loses access on the same PAT", async () => {
    const { reader, owner, token, projectId, customerGroupId, membership, task, requirement, link, risk } = fixture();
    const taskId = task("T"), requirementId = requirement("R", { stage: "程序开发", status: "confirmed" });
    link(taskId, requirementId);
    const riskId = risk("R");
    const sourceDocumentId = db.insert(schema.sourceDocuments).values({
      projectId, customerGroupId, title: "合成笔记", sourceType: "note", createdBy: owner.id,
      occurredAt: new Date(), contentText: "合成笔记正文",
    }).returning().get().id;
    const project = { projectId }, file = { projectId, sourceDocumentId };
    const calls = [
      ["get_project", project, { id: projectId }],
      ["list_project_tasks", project, { items: [{ id: taskId }] }],
      [mine, project, { items: [{ id: taskId, requirements: [{ id: requirementId }] }] }],
      [requirements, project, { projectId, items: [{ id: requirementId, tasks: [{ id: taskId }] }] }],
      [risks, project, { projectId, items: [{ id: riskId }] }],
      ["list_project_plan", project, { projectId, tasks: [{ id: taskId }] }],
      ["get_project_gantt", project, { projectId, rows: [{ id: requirementId, taskIds: [taskId] }] }],
      ["get_project_progress", project, { projectId, summary: { requirementCount: 1, total: 1 } }],
      ["list_project_files", project, { projectId, items: [file] }],
      ["get_project_file", file, { ...file, readMode: "text" }],
      ["read_project_file", file, { ...file, status: "ok", text: "合成笔记正文" }],
    ] as const;
    const quote = issueAgentToken(reader.id, "quote", ["quote"]);
    const before = businessSnapshot();
    const filter = { search: "项目R" };
    expect(await query(token, "list_projects", filter)).toMatchObject({ items: [{ id: projectId }] });
    await denied(quote.token, "list_projects", filter);
    for (const [name, args, expected] of calls) {
      expect(await query(token, name, args), name).toMatchObject(expected);
      await denied(quote.token, name, args);
    }
    expect(businessSnapshot()).toEqual(before);

    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.id, membership)).run();
    expect(await query(token, "list_projects", filter)).toEqual(empty);
    expect(await query(token, mine)).toEqual(empty);
    for (const [name, args] of calls) await denied(token, name, args);
    expect(await query(owner.pat.token, "read_project_file", file)).toMatchObject({ text: "合成笔记正文" });
  });

  it("applies membership and project visibility before pagination and rechecks the same PAT after revocation", async () => {
    const { reader, owner, token, internal, projectId, secret, membership, clearance, internalMember,
      task, collaborate, requirement, risk } = fixture();
    const first = task("内", { projectId: internal });
    const second = task("限", { ownerUserId: owner.id });
    collaborate(second);
    const third = task("密", { projectId: secret });
    requirement("密", { projectId: secret });
    risk("密", { projectId: secret });
    expect(await query(token, mine, { limit: 1 })).toMatchObject({ items: [{ id: second }], nextCursor: second });
    expect(await query(token, mine, { cursor: second })).toMatchObject({ items: [{ id: first }], nextCursor: null });
    expect(await query(owner.pat.token, mine)).toMatchObject({
      items: [{ id: second, owner: owner.person, collaborators: [reader.person] }],
    });
    for (const name of names) {
      expect(await denied(token, name, { projectId: secret })).toBe(await denied(token, name, { projectId: 99999 }));
    }
    const change = (id: number, fields: { leftAt?: Date; canViewConfidential?: number }) =>
      db.update(schema.projectMembers).set(fields).where(eq(schema.projectMembers.id, id)).run();
    change(clearance, { canViewConfidential: 1 });
    expect(await query(token, mine)).toMatchObject({ items: [{ id: third }, { id: second }, { id: first }] });
    for (const name of [requirements, risks])
      expect(await query(token, name, { projectId: secret })).toMatchObject({ items: [{ code: "密" }] });
    change(clearance, { canViewConfidential: 0 });
    change(membership, { leftAt: new Date() });
    change(internalMember, { leftAt: new Date() });
    for (const name of names) {
      await denied(token, name, { projectId });
      await denied(token, name, { projectId: secret });
    }
    expect(await query(token, mine)).toEqual(empty);
    expect(await query(token, mine, { projectId: internal })).toEqual(empty);
    sqlite.prepare(`INSERT INTO access_requests
      (object_type, object_id, applicant_id, reason, status, processed_by, processed_at)
      VALUES ('project', ?, ?, 'fixture', 'approved', ?, unixepoch())`).run(projectId, reader.id, owner.id);
    await query(token, requirements, { projectId });
    expect(await query(token, mine, { projectId })).toEqual(empty);
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, reader.id)).run();
    expect((await rpc(token, "tools/call", { name: mine })).status).toBe(401);
  });

  it("deduplicates owner/collaborator and multiple links, filtering by inclusive deadline and effective status", async () => {
    const { token, reader, owner, projectId, secret, task, collaborate, link, requirement } = fixture();
    const end = "2000-02-29";
    const id = task("T", { status: "blocked", plannedStartDate: "2000-02-28", plannedEndDate: end,
      notes: "核对", blockerNote: "待确认" });
    collaborate(id);
    const b = requirement("B"), a = requirement("A");
    for (const req of [b, a, requirement("禁止外泄1", { deletedAt: new Date() }), requirement("禁止外泄2", { projectId: secret })])
      link(id, req);
    link(id, requirement("禁止外泄3"), secret);
    const done = task("完成", { status: "done", plannedEndDate: "2000-01-01" });
    const pending = task("未排期", { status: "in_progress" });
    task("撤销", { status: "cancelled", plannedEndDate: end });
    task("已删除", { deletedAt: new Date() });
    task("阶段", { itemType: "phase" });
    collaborate(task("不属于我", { ownerUserId: owner.id }), secret);
    const expected = {
      id, code: "T", title: "任务T", project: { id: projectId, code: "R", name: "项目R" },
      owner: reader.person, status: "blocked", unfinished: true, overdue: true,
      plannedStartDate: "2000-02-28", plannedEndDate: end, notes: "核对", blockerNote: "待确认",
      requirements: [{ id: a, code: "A", title: "需求A" }, { id: b, code: "B", title: "需求B" }],
    };
    expect(await query(token, mine)).toMatchObject({
      items: [{ id: pending, overdue: false }, { id: done, unfinished: false, overdue: false }, expected], nextCursor: null,
    });
    for (const args of [{ status: "overdue" }, { status: "blocked", projectId }, { dueFrom: end, dueTo: end }])
      expect(await query(token, mine, args)).toMatchObject({ items: [expected], nextCursor: null });
    expect(await query(token, mine, { status: "unfinished" })).toMatchObject({ items: [{ id: pending }, { id }] });
    expect(await query(token, mine, { status: "done" })).toMatchObject({ items: [{ id: done }] });
    expect(await query(token, mine, { dueTo: "2000-02-28" })).toMatchObject({ items: [{ id: done }] });
    expect(await query(token, mine, { dueFrom: "2000-03-01" })).toEqual(empty);
  });

  it("keeps the overdue filter consistent with returned flags for historical states", async () => {
    const { token, task } = fixture();
    task("今天", { plannedEndDate: localPlanDate() });
    task("无日期", { plannedEndDate: "" });
    const id = task("历史", { status: "legacy", plannedEndDate: "2000-01-01" });
    const result = await query(token, mine, { status: "overdue" });
    expect(result).toMatchObject({ items: [{ id, overdue: true }], nextCursor: null });
    expect(await query(token, mine, { status: "unfinished" })).toMatchObject({
      items: [{ code: "无日期", overdue: false }, { code: "今天", overdue: false }],
    });
  });

  it("uses the local calendar date and excludes today, unscheduled, cancelled and completed tasks from overdue", () => {
    const today = localPlanDate(new Date(2028, 2, 1, 0, 1));
    expect(today).toBe("2028-03-01");
    const task = { status: "blocked", plannedEndDate: "2028-02-29" };
    expect(isTaskOverdue(task, today)).toBe(true);
    for (const status of ["done", "cancelled"]) expect(isTaskOverdue({ ...task, status }, today)).toBe(false);
    for (const plannedEndDate of [today, null]) expect(isTaskOverdue({ ...task, plannedEndDate }, today)).toBe(false);
  });

  it("computes completion across all task pages and keeps only same-project live links including historical associations", async () => {
    const { token, reader, owner, task, link, requirement, collaborate, projectId, secret } = fixture();
    const stage = "原型设计";
    const blank = requirement("空");
    const historical = requirement("旧", { status: "rejected" });
    const requirementId = requirement("A", { title: "文案_%", stage });
    const foreign = requirement("禁止外泄", { projectId: secret });
    requirement("删除", { deletedAt: new Date() });
    const blocked = task("受阻", { status: "blocked", ownerUserId: owner.id, plannedStartDate: "2026-01-01",
      plannedEndDate: "2026-01-03", notes: "第一行\n第二行" });
    collaborate(blocked);
    const done = task("完成", { status: "done" });
    link(done, historical);
    link(task("撤销", { status: "cancelled" }), historical);
    for (const id of [blocked, done, task("阶段", { itemType: "phase" }), task("删除", { deletedAt: new Date() }),
      task("禁止外泄", { projectId: secret })]) link(id, requirementId);
    link(task("错项目关联"), requirementId, secret);
    const summary = { id: requirementId, code: "A", stage, title: "文案_%", completion: "受阻", taskCount: 2 };
    expect(await query(token, requirements, { projectId, taskLimit: 1, limit: 1 })).toEqual({
      projectId, nextCursor: requirementId, items: [{ ...summary, nextTaskCursor: done,
        tasks: [{ id: done, code: "完成", title: "任务完成", status: "done" }] }],
    });
    expect(await query(token, requirements, { projectId, cursor: requirementId })).toMatchObject({
      items: [{ id: historical, completion: "已完成", taskCount: 2 },
        { id: blank, completion: "未开始", taskCount: 0, tasks: [], nextTaskCursor: null }], nextCursor: null,
    });
    for (const filter of [{ stage }, { search: "_%" }])
      expect(await query(token, requirements, { projectId, ...filter })).toMatchObject({ items: [summary] });
    expect(await query(token, requirements, { projectId, requirementId, taskCursor: done })).toMatchObject({
      items: [{ ...summary, nextTaskCursor: null, tasks: [{ id: blocked, owner: owner.person, collaborators: [reader.person],
        plannedStartDate: "2026-01-01", plannedEndDate: "2026-01-03", notes: "第一行\n第二行" }] }],
    });
    expect(await query(token, requirements, { projectId, requirementId: foreign })).toEqual({ projectId, ...empty });
  });

  it("matches full workbench risk counts despite pagination, filters, deleted rows and unknown historical statuses", async () => {
    const { token, reader, owner, risk, projectId, secret, internal } = fixture();
    expect(await query(token, risks, { projectId: internal })).toEqual({ projectId: internal, ...empty, counts: countProjectRisks(internal) });
    const open = risk("一"), unknown = risk("二", { status: "legacy" }), closed = risk("三", { status: "closed" });
    const id = risk("四", { ownerUserId: owner.id, status: "mitigating", likelihood: "high", mitigation: "分步确认" });
    db.insert(schema.projectRiskCollaborators).values({ projectId, riskId: id, userId: reader.id, createdBy: owner.id }).run();
    risk("已删", { deletedAt: new Date() });
    risk("禁止外泄", { projectId: secret });
    const counts = countProjectRisks(projectId);
    expect(counts).toEqual({ total: 4, open: 1, mitigating: 1, closed: 1, unclosed: 3 });
    const item = { id, code: "四", description: "风险四", owner: owner.person, collaborators: [reader.person],
      status: "mitigating", likelihood: "high", mitigation: "分步确认" };
    expect(await query(token, risks, { projectId, limit: 1 })).toEqual({ projectId, items: [item], nextCursor: id, counts });
    for (const filter of [{ ownerUserId: owner.id }, { likelihood: "high" }, { status: "mitigating" }])
      expect(await query(token, risks, { projectId, ...filter })).toEqual({ projectId, items: [item], nextCursor: null, counts });
    expect(await query(token, risks, { projectId, status: "unclosed", cursor: id })).toMatchObject({
      items: [{ id: unknown }, { id: open, owner: null, collaborators: [] }], counts, nextCursor: null,
    });
    expect(await query(token, risks, { projectId, status: "closed" })).toMatchObject({ items: [{ id: closed }], counts });
  });

  it("rejects actor injection, invalid dates, unsupported filters, bad cursors and disabled paths", async () => {
    const { token, projectId, owner } = fixture();
    for (const name of names) {
      for (const fields of [{ userId: owner.id }, { role: "admin" }, { limit: 0 }, { limit: 51 }, { cursor: -1 },
        { projectId: "1" }, { projectId: Number.MAX_SAFE_INTEGER + 1 }, { unknown: true }])
        await denied(token, name, { projectId, ...fields });
    }
    for (const args of [{ dueFrom: "2026-02-29" }, { dueTo: "0000-01-01" },
      { dueFrom: "2026-02-02", dueTo: "2026-02-01" }, { status: "cancelled" }]) await denied(token, mine, args);
    for (const args of [{ taskCursor: 1 }, { taskLimit: 51 }, { stage: "不存在" }, { search: " " }, { requirementId: 0 }])
      await denied(token, requirements, { projectId, ...args });
    for (const args of [{ likelihood: "extreme" }, { status: "legacy" }, { ownerUserId: -1 }])
      await denied(token, risks, { projectId, ...args });
    for (const name of [requirements, risks]) await denied(token, name);
    Object.assign(env, { featureProjectPlan: false });
    for (const name of [mine, requirements]) await denied(token, name, { projectId });
    await query(token, risks, { projectId });
    Object.assign(env, { featureProjectPlan: true, featureProjectSpace: false });
    for (const name of names) await denied(token, name, { projectId });
  });
});
