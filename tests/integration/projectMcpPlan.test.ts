import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { REQUIREMENT_STAGES } from "@contracts/requirementStage";
import * as schema from "@db/schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import { createApp } from "../../api/app";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { appRouter } from "../../api/router";
import { issueAgentToken, revokeAgentToken } from "../../api/services/quoteAgentService";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env,
    featureProjectSpace: true, featureProjectPlan: true, featureProjectMemoryWrite: true,
  } };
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

// Keep #403's real allowlist. Only add #397 at the test registration point.
vi.mock("../../api/application/mcp/projectTools", async importOriginal => {
  const { projectTools } = await importOriginal<typeof import("../../api/application/mcp/projectTools")>();
  const { projectMcpPlanTools } = await import("../../api/application/project/mcp/planQueries");
  return { projectTools: [...projectTools, ...projectMcpPlanTools] };
});

const app = createApp();
const db = getDb();
const sqlite = getSqliteClient();
const tools = ["list_project_plan", "get_project_gantt", "get_project_progress"];

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql", import.meta.url), "utf8"));
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT mcp_plan"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO mcp_plan; RELEASE mcp_plan");
  Object.assign(env, { featureProjectSpace: true, featureProjectPlan: true });
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const account = (username: string) => db.insert(schema.users).values({
    username, status: "approved", passwordHash: "private-fixture",
  }).returning().get();
  const owner = account("owner"), reader = account("reader"), other = account("other");
  const group = db.insert(schema.customerGroups).values({ name: "合成客户", normalizedName: "test" }).returning().get();
  const stage = db.insert(schema.stages).values({ name: "程序开发", stageType: "project" }).returning().get();
  const project = (code: string, accessLevel: string) => db.insert(schema.projects).values({
    code, name: code, customerGroupId: group.id, accessLevel, ownerUserId: owner.id, stageId: stage.id,
  }).returning().get().id;
  const projectId = project("P-1", "restricted"), secret = project("P-2", "confidential");
  const member = (id: number, userId: number, role: string) => db.insert(schema.projectMembers).values({
    projectId: id, userId, role, createdBy: owner.id,
  }).returning().get().id;
  member(projectId, owner.id, "owner");
  const membership = member(projectId, reader.id, "observer");
  const clearance = member(secret, reader.id, "developer");
  const caller = (user: typeof owner) => appRouter.createCaller({
    user, req: new Request("http://fixture.invalid"), resHeaders: new Headers(),
  });
  const requirement = (code: string, target = projectId, deletedAt: Date | null = null) =>
    db.insert(schema.requirements).values({
      projectId: target, code, title: "需求" + code, stage: "程序开发", status: "confirmed",
      customerStatement: "private-fixture", createdBy: owner.id, deletedAt,
    }).returning().get();
  const pat = issueAgentToken(reader.id, "read", ["project:read"]);
  return { owner, reader, other, stage, projectId, secret, membership, clearance, requirement,
    api: caller(owner), readerApi: caller(reader), pat, token: pat.token };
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

async function call(token: string, name: string, args: object, expectError = false) {
  const response = await rpc(token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { result } = await response.json() as { result: { isError: boolean; content: [{ text: string }] } };
  expect(result.isError).toBe(expectError);
  const text = result.content[0].text;
  expect(text).not.toContain(token);
  expect(text).not.toMatch(/private-fixture|inaccessible|passwordHash|accessLevel|canViewConfidential|tokenVersion/);
  return expectError ? text : JSON.parse(text) as unknown;
}

function snapshot() {
  return ["projects", "project_members", "requirements", "project_plan_items", "project_task_requirement_links",
    "project_plan_item_events", "project_events", "domain_outbox"].map(table =>
    sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}

describe("project plan tools over MCP", () => {
  it("discovers strict project:read tools alongside #383, rejects wrong scopes, identity injection and disabled features", async () => {
    const { token, reader, projectId } = fixture();
    const visible = await discover(token);
    const original = ["list_projects", "get_project", "list_project_tasks"];
    expect(visible.map(t => t.name).sort()).toEqual([...original, ...tools].sort());
    const quote = issueAgentToken(reader.id, "quote", ["quote"]);
    const quoteNames = (await discover(quote.token)).map(t => t.name);
    expect(quoteNames).toContain("list_quote_baselines");
    for (const name of tools) {
      expect(visible.find(t => t.name === name)?.inputSchema).toMatchObject({
        type: "object", additionalProperties: false, required: ["projectId"],
        properties: { stage: { enum: REQUIREMENT_STAGES } },
      });
      expect(quoteNames).not.toContain(name);
      await call(quote.token, name, { projectId }, true);
      for (const bad of [{}, { projectId: "1" }, { projectId: 0 }, { projectId, stage: "其他" },
        { projectId, userId: reader.id }, { projectId, role: "admin" }, { projectId, accessLevel: "internal" }])
        await call(token, name, bad, true);
    }
    await call(token, "list_project_plan", { projectId, startDate: "2026-01-01" }, true);
    for (const name of ["get_project_gantt", "get_project_progress"]) {
      await call(token, name, { projectId, startDate: "2025-02-29" }, true);
      await call(token, name, { projectId, startDate: "2026-01-02", endDate: "2026-01-01" }, true);
    }
    Object.assign(env, { featureProjectPlan: false });
    for (const name of tools) await call(token, name, { projectId }, true);
    await call(token, "get_project", { projectId });
    Object.assign(env, { featureProjectSpace: false, featureProjectPlan: true });
    for (const name of tools) await call(token, name, { projectId }, true);
  });

  it("rechecks each project and credential on every call without disclosing hidden totals", async () => {
    const f = fixture();
    const { token, projectId, secret, reader, other } = f;
    f.requirement("R1");
    f.requirement("R2", secret);
    const outsider = issueAgentToken(other.id, "other", ["project:read"]);
    for (const name of tools) {
      await call(token, name, { projectId });
      const unavailable = await call(outsider.token, name, { projectId: 999999 }, true);
      expect(await call(outsider.token, name, { projectId }, true)).toEqual(unavailable);
      expect(await call(token, name, { projectId: secret }, true)).toEqual(unavailable);
    }
    const request = sqlite.prepare(`INSERT INTO access_requests
      (object_type,object_id,applicant_id,reason,status,processed_by,processed_at)
      VALUES ('project',?,?,'fixture','approved',?,unixepoch())`).run(projectId, other.id, f.owner.id);
    db.update(schema.projectMembers).set({ canViewConfidential: 1 }).where(eq(schema.projectMembers.id, f.clearance)).run();
    for (const name of tools) {
      await call(outsider.token, name, { projectId });
      await call(token, name, { projectId: secret });
    }
    sqlite.prepare("UPDATE access_requests SET status='cancelled' WHERE id=?").run(request.lastInsertRowid);
    db.update(schema.projectMembers).set({ canViewConfidential: 0 }).where(eq(schema.projectMembers.id, f.clearance)).run();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.id, f.membership)).run();
    for (const name of tools) {
      await call(outsider.token, name, { projectId }, true);
      await call(token, name, { projectId: secret }, true);
      await call(token, name, { projectId }, true);
    }
    expect(revokeAgentToken(reader.id, f.pat.id)).toBe(true);
    expect((await rpc(token, "tools/list")).status).toBe(401);
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, other.id)).run();
    expect((await rpc(outsider.token, "tools/list")).status).toBe(401);
  });

  it("returns all seven empty stages and does not synthesize tasks, dates or progress", async () => {
    const { token, projectId, stage } = fixture();
    const header = { projectId, stageId: stage.id, stageName: stage.name };
    const stages = REQUIREMENT_STAGES.map(stage => ({ stage, requirementCount: 0, taskCount: 0 }));
    expect(await call(token, "list_project_plan", { projectId })).toMatchObject({
      ...header, stages, tasks: [], unlinkedTaskIds: [],
    });
    expect(await call(token, "get_project_gantt", { projectId })).toMatchObject({ ...header, rows: [], tasks: [] });
    expect(await call(token, "get_project_progress", { projectId })).toMatchObject({
      ...header, stages, summary: { total: 0, completed: 0, overdue: 0, unscheduled: 0, overallProgress: 0 },
      overdueTasks: [], unscheduledTasks: [],
    });
  });

  it("scopes every link endpoint, matches projectPlan.list and writes only access metadata", async () => {
    const { token, projectId, secret, owner, reader, pat, readerApi, requirement } = fixture();
    const live = requirement("REQ-1"), removed = requirement("inaccessible-removed", projectId, new Date());
    const foreign = requirement("inaccessible-other", secret);
    const task = (code: string, patch: Partial<typeof schema.projectPlanItems.$inferInsert> = {}) =>
      db.insert(schema.projectPlanItems).values({
        projectId, code, title: code, itemType: "task", createdBy: owner.id, notes: "private-fixture", ...patch,
      }).returning().get().id;
    const phase = task("自定义阶段", { itemType: "phase" });
    const blocked = task("T-1", { parentId: phase, status: "blocked", progress: 42,
      plannedStartDate: "2001-02-01", plannedEndDate: "2001-02-02" });
    const orphan = task("T-2");
    const link = (taskId: number, requirementId: number, target = projectId) =>
      db.insert(schema.projectTaskRequirementLinks).values({
        projectId: target, taskId, requirementId, createdBy: owner.id,
      }).run();
    link(blocked, live.id);
    link(blocked, foreign.id);
    link(orphan, removed.id);
    link(orphan, live.id, secret);
    link(task("inaccessible-foreign", { projectId: secret }), live.id);
    link(task("inaccessible-deleted", { deletedAt: new Date() }), live.id);
    link(task("inaccessible-parent", { parentId: 999999 }), live.id);

    const plan = await readerApi.projectPlan.list({ projectId });
    const { currentPhase, ...summary } = plan.summary;
    expect(summary).toMatchObject({ total: 2, completed: 0, overallProgress: 21, overdue: 1 });
    expect(currentPhase).toBe("自定义阶段");
    expect(plan.phases[0].tasks[0].requirements.map(r => r.id)).toEqual([live.id]);
    expect(plan.unassignedTasks.map(t => t.id)).toEqual([orphan]);
    const before = snapshot();
    const row = { id: live.id, code: live.code, title: live.title, stage: live.stage, status: "blocked",
      startDate: "2001-02-01", endDate: "2001-02-02", taskIds: [blocked] };
    expect(await call(token, "list_project_plan", { projectId })).toMatchObject({
      currentPhase, phases: [{ id: phase, taskIds: [blocked], progress: 42 }],
      tasks: [{ id: blocked, overdue: true }, { id: orphan, scheduled: false }], unlinkedTaskIds: [orphan],
      stages: expect.arrayContaining([expect.objectContaining({ stage: live.stage, requirements: [expect.objectContaining(row)] })]),
    });
    expect(await call(token, "get_project_gantt", { projectId })).toMatchObject({
      rows: [row], tasks: [{ id: blocked, scheduled: true }],
    });
    expect(await call(token, "get_project_progress", { projectId })).toMatchObject({
      currentPhase, summary: { ...summary, requirementCount: 1, blocked: 1, unscheduled: 1 },
      overdueTasks: [{ id: blocked }], unscheduledTasks: [{ id: orphan }],
    });
    expect(snapshot()).toEqual(before);

    const audit = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation"))
      .orderBy(schema.auditLogs.id).all();
    expect(audit).toHaveLength(tools.length * 2);
    for (const [i, tool] of tools.entries()) {
      const [started, finished] = audit.slice(i * 2, i * 2 + 2);
      const base = { actorUserId: reader.id, entityId: pat.id, entityType: "quote_agent_token", source: "agent" };
      expect(started).toMatchObject(base);
      expect(finished).toMatchObject(base);
      expect(started.afterJson).toEqual({ tool, transport: "rpc", outcome: "started" });
      expect(finished.afterJson).toEqual({ tool, transport: "rpc", outcome: "success", operationId: started.id });
    }
  });

  it("counts shared work once and does not let a date window complete an unfinished requirement", async () => {
    const { token, projectId, requirement, owner, readerApi } = fixture();
    const a = requirement("REQ-1000"), b = requirement("REQ-99"), c = requirement("REQ-2");
    const add = (code: string, status: string, day: string, reqs: number[]) => {
      const { id } = db.insert(schema.projectPlanItems).values({
        projectId, code, title: code, itemType: "task", status, progress: 40, createdBy: owner.id,
        plannedStartDate: day, plannedEndDate: day,
      }).returning().get();
      db.insert(schema.projectTaskRequirementLinks).values(reqs.map(requirementId => ({
        projectId, taskId: id, requirementId, createdBy: owner.id,
      }))).run();
      return id;
    };
    const done = add("T1", "done", "2000-01-05", [a.id, b.id]);
    const open = add("T2", "in_progress", "2000-01-07", [a.id]);
    const cancelled = add("T3", "cancelled", "2000-01-01", [a.id, c.id]);
    const input = { projectId, stage: a.stage };
    expect(await call(token, "get_project_gantt", input)).toMatchObject({
      rows: [
        { id: c.id, status: "cancelled", startDate: "2000-01-01", taskIds: [cancelled] },
        { id: b.id, status: "done", startDate: "2000-01-05", taskIds: [done] },
        { id: a.id, status: "in_progress", startDate: "2000-01-05", endDate: "2000-01-07", taskIds: [done, open, cancelled] },
      ],
    });
    const { summary } = await readerApi.projectPlan.list({ projectId });
    expect(summary).toMatchObject({ total: 2, completed: 1, overdue: 1, overallProgress: 70 });
    expect(await call(token, "get_project_progress", input)).toMatchObject({
      summary: { total: 2, completed: 1, inProgress: 1, cancelled: 1, overallProgress: summary.overallProgress },
      stages: [{ stage: a.stage, taskCount: 2, completedTasks: 1, completedRequirements: 1, requirementPercent: 33 }],
      overdueTasks: [{ id: open }],
    });
    // Only C is fully cancelled. A's cancelled task cannot bring its live work into Jan 1.
    const early = { ...input, endDate: "2000-01-01" };
    expect(await call(token, "get_project_progress", early)).toMatchObject({
      summary: { total: 0, cancelled: 1, requirementCount: 1, completedRequirements: 0 },
      stages: [{ requirementCount: 1, taskCount: 0, cancelled: 1 }],
    });
    const day = { ...input, startDate: "2000-01-05", endDate: "2000-01-05" };
    expect(await call(token, "get_project_progress", day)).toMatchObject({
      summary: { total: 1, completed: 1, overallProgress: 100, requirementCount: 2, completedRequirements: 1 },
      stages: [{ stage: a.stage, requirementPercent: 50 }], overdueTasks: [],
    });
  });

  it("reflects workbench scheduling, status, requirement stage and task deletion on the same reader PAT", async () => {
    const { projectId, token, requirement, api, readerApi } = fixture();
    const req = requirement("REQ-42");
    const version = () => db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()!.version;
    const [task] = await api.projectPlan.createTasks({
      projectId, expectedProjectVersion: version(),
      tasks: [{ title: "合成测试任务", requirementIds: [req.id], priority: "medium" }],
    });
    const filter = { projectId, stage: req.stage };
    expect(await call(token, "get_project_progress", filter)).toMatchObject({
      summary: { total: 1, notStarted: 1, unscheduled: 1, overdue: 0 }, unscheduledTasks: [{ id: task.id }],
    });
    const updated = await api.projectPlan.updateItem({
      itemId: task.id, expectedVersion: task.version, expectedProjectVersion: version(),
      plannedStartDate: "2000-02-28", plannedEndDate: "2000-02-29",
    });
    const range = { ...filter, startDate: "2000-02-29", endDate: "2000-02-29" };
    expect(await call(token, "get_project_gantt", range)).toMatchObject({
      rows: [{ id: req.id, startDate: "2000-02-28", endDate: "2000-02-29", taskIds: [task.id] }],
    });
    expect(await call(token, "get_project_progress", range)).toMatchObject({
      summary: { overdue: 1, unscheduled: 0 }, overdueTasks: [{ id: task.id }],
    });
    await api.projectPlan.changeTaskStatus({
      taskId: task.id, status: "done", expectedVersion: updated.version, expectedProjectVersion: version(),
    });
    await api.requirement.update({
      requirementId: req.id, stage: "软件测试", expectedVersion: req.version,
      expectedProjectVersion: version(), changeReason: "合成阶段变更",
    });
    expect(await call(token, "get_project_gantt", filter)).toMatchObject({ rows: [], tasks: [] });
    const moved = { projectId, stage: "软件测试" };
    expect(await call(token, "list_project_plan", moved)).toMatchObject({
      stages: [{ stage: moved.stage, requirementCount: 1, completedRequirements: 1,
        requirementPercent: 100, taskCount: 1, completedTasks: 1, requirements: [{ id: req.id, status: "done" }] }],
      tasks: [{ id: task.id, status: "done", overdue: false }],
    });
    const plan = await readerApi.projectPlan.list({ projectId });
    expect(plan.summary).toMatchObject({ completed: 1, overdue: 0, overallProgress: 100 });
    expect(await call(token, "get_project_progress", moved)).toMatchObject({
      summary: { completed: 1, overdue: 0, overallProgress: 100 }, overdueTasks: [],
    });

    const target = { projectId, taskId: task.id };
    const preview = await api.projectPlan.previewDeleteTask(target);
    await api.projectPlan.deleteTask({ ...target, ...preview, operationId: "fixture-task-removal" });
    expect(await call(token, "get_project_gantt", moved)).toMatchObject({
      rows: [{ id: req.id, startDate: null, endDate: null, taskIds: [] }], tasks: [],
    });
    expect(await call(token, "get_project_progress", moved)).toMatchObject({
      summary: { requirementCount: 1, completedRequirements: 0, total: 0, completed: 0, overdue: 0 },
    });
  });
});
