import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { accessRequestSchema } from "@db/access-request-schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import { projectTools } from "../../api/application/mcp/projectTools";
import { createToolRegistry } from "../../api/application/mcp/tool";
import { projectMcpRiskWriteTools } from "../../api/application/project/mcp/riskWrites";
import { assignRiskPeople } from "../../api/application/project/riskPeople";
import { readProjectRisks } from "../../api/application/project/riskStatus";
import type { SessionUser } from "../../api/context";
import { env } from "../../api/lib/env";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { getProjectOverviewCounts } from "../../api/repositories/projectRepository";
import { issueAgentToken, resolveAgentToken } from "../../api/services/quoteAgentService";
import { projectQueryNames } from "../support/projectMcpQueries";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectMemoryWrite: true,
    featureProjectMcpDownload: false } };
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
const create = "create_project_risk", update = "update_project_risk";
const assign = "assign_project_risk_members", status = "update_project_risk_status";

beforeAll(async () => {
  const blank = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(blank, current)) sqlite.exec(statement);
  sqlite.exec(accessRequestSchema);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT risk_mcp"); });
afterEach(() => {
  sqlite.exec("ROLLBACK TO risk_mcp; RELEASE risk_mcp");
  Object.assign(env, { featureProjectSpace: true, featureProjectMemoryWrite: true });
});
afterAll(() => { sqlite.close(); });

function fixture() {
  const account = (username: string) => db.insert(schema.users).values({
    username, displayName: "合成-" + username, passwordHash: "unused", role: "user", status: "approved",
  }).returning().get();
  const owner = account("owner"), member = account("member"), observer = account("observer"), outsider = account("outsider");
  const customerGroupId = db.insert(schema.customerGroups).values({ name: "测试", normalizedName: "test" }).returning().get().id;
  const project = (code: string) => db.insert(schema.projects).values({
    code, name: "项目" + code, ownerUserId: owner.id, customerGroupId, accessLevel: "restricted",
  }).returning().get().id;
  const projectId = project("P"), otherId = project("Q");
  const join = (id: number, userId: number, role: string) => db.insert(schema.projectMembers)
    .values({ projectId: id, userId, role, createdBy: owner.id }).returning().get().id;
  join(projectId, owner.id, "owner");
  join(otherId, owner.id, "owner");
  join(projectId, observer.id, "observer");
  const membership = join(projectId, member.id, "developer");
  const input = { projectId, expectedProjectVersion: 0, operationId: randomUUID(),
    description: "  联调延期  ", ownerUserId: member.id, likelihood: "high" };
  return { projectId, otherId, owner, member, observer, outsider, membership, input };
}

function snapshot() {
  return {
    projects: db.select().from(schema.projects).orderBy(schema.projects.id).all(),
    risks: db.select().from(schema.projectRisks).orderBy(schema.projectRisks.id).all(),
    people: db.select().from(schema.projectRiskCollaborators).all(),
    events: db.select().from(schema.projectEvents).orderBy(schema.projectEvents.id).all(),
    audits: db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityType, "risk")).orderBy(schema.auditLogs.id).all(),
    outbox: db.select().from(schema.domainOutbox).orderBy(schema.domainOutbox.id).all(),
  };
}

// Positive cases exercise the project-side contract only. The real registry stays closed to writes.
function write(user: SessionUser, name: string, args: Record<string, unknown>) {
  return projectMcpRiskWriteTools.find(tool => tool.name === name)!.execute(user, args);
}

async function seeded() {
  const f = fixture();
  await write(f.owner, create, f.input);
  const { id: riskId, version: expectedVersion } = snapshot().risks[0];
  return { ...f, target: { projectId: f.projectId, riskId, expectedVersion, operationId: randomUUID() } };
}

describe("isolated project risk writes (#423)", () => {
  it("keeps writes undiscoverable and denied even with the four definitions in a private registry", async () => {
    const { owner, input } = fixture();
    const token = issueAgentToken(owner.id, "read", ["project:read"]);
    const actor = resolveAgentToken(token.token)!;
    const names = [create, update, assign, status];
    expect(projectMcpRiskWriteTools.map(tool => tool.name).sort()).toEqual([...names].sort());
    expect(projectTools.some(tool => names.includes(tool.name))).toBe(false);
    const registry = createToolRegistry([...projectTools, ...projectMcpRiskWriteTools]);
    expect(registry.list(actor, "rpc").map(tool => tool.name)).toEqual(projectQueryNames);
    const before = snapshot();
    for (const tool of projectMcpRiskWriteTools) {
      expect(tool.requiredScope).toBe("project:write");
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      await expect(registry.call(actor, "rpc", tool.name, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const receipts = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "mcp.operation")).all();
    const denials = receipts.filter(row => row.afterJson?.outcome === "denied");
    expect(denials.map(row => row.afterJson?.tool).sort()).toEqual(names.sort());
    for (const row of denials)
      expect(row).toMatchObject({ source: "agent", actorUserId: owner.id, entityId: token.id });
    expect(JSON.stringify(receipts)).not.toContain("联调延期");
    expect(snapshot()).toEqual(before);
  });

  it("persists the actual risk and roster, with the same counts in overview and a second account's #396 query", async () => {
    const { owner, member, observer, projectId, input } = fixture();
    const saved = await write(owner, create, input);
    const [{ id: riskId }] = readProjectRisks(member, projectId);
    const counts = { total: 1, open: 1, mitigating: 0, closed: 0, unclosed: 1 };
    expect(saved).toMatchObject({ ok: true, projectId, operationId: input.operationId, result: {
      riskId, code: "RISK-001", description: "联调延期", likelihood: "high", status: "open", ownerUserId: member.id,
      version: 0, projectVersion: 1, replayed: false, counts,
    } });
    expect((await getProjectOverviewCounts(projectId)).openRisks).toBe(1);
    const target = { projectId, riskId };
    await write(member, update, { ...target, expectedVersion: 0, operationId: randomUUID(),
      description: "新排期", likelihood: "medium", mitigation: "准备备用环境" });
    const people = { ...target, expectedVersion: 1, operationId: randomUUID(), ownerUserId: owner.id,
      collaboratorIds: [member.id, member.id] };
    await expect(write(owner, assign, people)).resolves.toMatchObject({
      result: { ownerUserId: owner.id, collaboratorIds: [member.id], version: 2, projectVersion: 3 },
    });
    const close = { ...target, expectedVersion: 2, operationId: randomUUID(), status: "closed" };
    const closed = { ...counts, open: 0, unclosed: 0, closed: 1 };
    await expect(write(owner, status, close)).resolves.toMatchObject({
      result: { status: "closed", mitigation: "准备备用环境", counts: closed, version: 3 },
    });
    const actor = resolveAgentToken(issueAgentToken(observer.id, "read", ["project:read"]).token)!;
    await expect(createToolRegistry(projectTools).call(actor, "rpc", "list_project_risks", { projectId }))
      .resolves.toMatchObject({ counts: closed, items: [{ id: riskId, code: "RISK-001", description: "新排期",
        likelihood: "medium", status: "closed", mitigation: "准备备用环境", owner: { userId: owner.id },
        collaborators: [{ userId: member.id }] }] });
    expect((await getProjectOverviewCounts(projectId)).openRisks).toBe(0);
    const before = snapshot();
    await expect(write(owner, update, { ...target, expectedVersion: 3, operationId: randomUUID(), mitigation: null }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(snapshot()).toEqual(before);
    await expect(write(owner, status, { ...target, expectedVersion: 3, operationId: randomUUID(),
      status: "mitigating", note: "继续演练" })).resolves.toMatchObject({
      result: { counts: { ...counts, open: 0, mitigating: 1 }, mitigation: "继续演练", version: 4, projectVersion: 5 },
    });
    expect((await getProjectOverviewCounts(projectId)).openRisks).toBe(1);
    const { audits, events, outbox, projects } = snapshot();
    const actions = ["risk.created", "risk.updated", "risk.people_changed", "risk.status_changed", "risk.status_changed"];
    expect(audits.map(row => row.action)).toEqual(actions);
    expect(audits.map(row => row.actorUserId)).toEqual([owner.id, member.id, owner.id, owner.id, owner.id]);
    expect(events.map(row => row.actionType)).toEqual(actions);
    expect(events.map(row => row.createdBy)).toEqual(audits.map(row => row.actorUserId));
    for (const event of events) {
      expect(event).toMatchObject({ projectId, targetId: riskId, targetType: "risk" });
      expect(event.metadataJson?.riskOperationHash).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(audits[2]).toMatchObject({
      entityId: riskId, beforeJson: { ownerUserId: member.id, collaboratorIds: [] },
      afterJson: { ownerUserId: owner.id, collaboratorIds: [member.id] },
    });
    expect(outbox.map(row => row.aggregateVersion)).toEqual([1, 2, 3, 4, 5]);
    expect(outbox.map(row => row.uniqueKey)).toEqual(events.map(row => "memory:" + row.uniqueKey));
    expect(projects[0]).toMatchObject({ memoryRevision: 5, version: 5 });
  });

  it("allows a member to assign themselves on creation but never grants management through ownership", async () => {
    const { owner, member, observer, input, projectId } = fixture();
    await expect(write(member, create, input)).resolves.toMatchObject({
      result: { ownerUserId: member.id, projectVersion: 1, version: 0 },
    });
    const { id: riskId } = snapshot().risks[0];
    const target = { projectId, riskId, expectedVersion: 0, operationId: randomUUID() };
    const before = snapshot();
    await expect(write(member, assign, { ...target, ownerUserId: null, collaboratorIds: [] }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, observer.id)).run();
    await expect(write(owner, assign, { ...target, ownerUserId: member.id, collaboratorIds: [observer.id] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(snapshot()).toEqual(before);
    await expect(write(member, create, { projectId, operationId: randomUUID(), expectedProjectVersion: 1,
      description: input.description })).resolves.toMatchObject({
      result: { code: "RISK-002", ownerUserId: null, likelihood: "medium", counts: { total: 2, unclosed: 2 } },
    });
    const unassigned = snapshot();
    await expect(write(member, update, { ...target, riskId: unassigned.risks[1].id, description: "不能修改" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(snapshot()).toEqual(unassigned);
  });

  it("rejects mixed actions, injected identity, unsupported fields, missing concurrency guards and disabled writes", async () => {
    const { owner, input } = fixture();
    const before = snapshot();
    for (const change of [
      { operationId: "invalid" }, { operationId: undefined }, { expectedProjectVersion: undefined },
      { ownerUserId: -1 }, { actorId: owner.id }, { role: "admin" }, { description: " " }, { likelihood: "critical" },
      { description: "长".repeat(5001) }, { collaboratorIds: [owner.id] }, { status: "closed", mitigation: "说明" },
    ]) await expect(write(owner, create, { ...input, ...change })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const target = { projectId: input.projectId, riskId: 1, expectedVersion: 0, operationId: randomUUID() };
    for (const change of [{}, { ownerUserId: owner.id }, { description: "更新", expectedVersion: undefined }])
      await expect(write(owner, update, { ...target, ...change })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const change of [{ status: "unknown" }, { status: "closed", note: "长".repeat(1001) }])
      await expect(write(owner, status, { ...target, ...change })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(write(owner, assign, { ...target, ownerUserId: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const flag of ["featureProjectSpace", "featureProjectMemoryWrite"]) {
      Object.assign(env, { [flag]: false });
      await expect(write(owner, create, input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      Object.assign(env, { [flag]: true });
    }
    expect(snapshot()).toEqual(before);
  });

  it("protects each action from lost responses, changed payloads and stale competing writers", async () => {
    const { owner, member, input, target } = await seeded();
    const patch = { ...target, description: "先提交的内容" };
    const people = { ...target, operationId: randomUUID(), expectedVersion: 1, ownerUserId: null, collaboratorIds: [member.id] };
    const close = { ...target, operationId: randomUUID(), expectedVersion: 2, status: "closed", note: "已演练" };
    // Discard successful responses and let other edits advance both versions before retrying.
    await write(owner, update, patch);
    // The other editor holds the same starting version. The first user's UUID cannot prove their write.
    await expect(write(member, update, patch)).rejects.toMatchObject({ code: "CONFLICT" });
    await write(owner, assign, people);
    await write(owner, status, close);
    const committed = snapshot();
    for (const [name, args, change] of [
      [create, input, { description: "另一风险" }],
      [update, patch, { description: "别的内容" }],
      [assign, people, { collaboratorIds: [] }],
      [status, close, { status: "open" }],
    ] as const) {
      await expect(write(owner, name, args)).resolves.toMatchObject({ result: {
        riskId: target.riskId, replayed: true, version: 3, projectVersion: 4, status: "closed",
        description: patch.description, mitigation: close.note, collaboratorIds: [member.id], counts: { unclosed: 0 },
      } });
      await expect(write(owner, name, { ...args, ...change })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(write(owner, name, { ...args, operationId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await expect(write(owner, assign, { ...people, operationId: input.operationId, expectedVersion: 3 }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(committed);
  });

  it("handles simultaneous retries once and permits only one writer with the same original version", async () => {
    const { owner, member, input, projectId } = fixture();
    const responses = await Promise.all([write(owner, create, input), write(owner, create, input)]);
    expect(responses).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: expect.objectContaining({ replayed: false }) }),
      expect.objectContaining({ result: expect.objectContaining({ replayed: true }) }),
    ]));
    const created = snapshot();
    expect(created.risks).toHaveLength(1);
    expect(created.audits).toHaveLength(1);
    const target = { projectId, riskId: created.risks[0].id, expectedVersion: 0 };
    const attempts = await Promise.allSettled([
      write(owner, update, { ...target, operationId: randomUUID(), description: "甲的修改" }),
      write(member, update, { ...target, operationId: randomUUID(), description: "乙的修改" }),
    ]);
    expect(attempts.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find(item => item.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
    const current = snapshot();
    expect(current.risks[0].description).toBe(attempts[0].status === "fulfilled" ? "甲的修改" : "乙的修改");
    expect(current.risks[0].version).toBe(1);
    expect(current.projects[0].memoryRevision).toBe(2);
    expect(current.events).toHaveLength(2);
    expect(current.audits).toHaveLength(2);
    expect(current.outbox).toHaveLength(2);
  });

  it("requires current confidential clearance even when replaying an owner's earlier edit", async () => {
    const { member, projectId, membership, target } = await seeded();
    db.update(schema.projects).set({ accessLevel: "confidential" }).where(eq(schema.projects.id, projectId)).run();
    const patch = { ...target, mitigation: "确认联调时间" };
    const original = snapshot();
    await expect(write(member, update, patch)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(snapshot()).toEqual(original);
    db.update(schema.projectMembers).set({ canViewConfidential: 1 }).where(eq(schema.projectMembers.id, membership)).run();
    await expect(write(member, update, patch)).resolves.toMatchObject({ result: { version: 1, replayed: false } });
    const committed = snapshot();
    db.update(schema.projectMembers).set({ canViewConfidential: 0 }).where(eq(schema.projectMembers.id, membership)).run();
    await expect(write(member, update, patch)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(snapshot()).toEqual(committed);
  });

  it("rejects wrong project, inaccessible accounts, invalid personnel and closing without a measure", async () => {
    const { owner, member, observer, outsider, otherId, input, target } = await seeded();
    const roster = { ...target, ownerUserId: owner.id, collaboratorIds: [member.id] };
    const before = snapshot();
    await expect(write(observer, create, { ...input, expectedProjectVersion: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(write(outsider, create, { ...input, expectedProjectVersion: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    sqlite.prepare(`INSERT INTO access_requests
      (object_type, object_id, applicant_id, reason, status, processed_by, processed_at)
      VALUES ('project', ?, ?, '只读', 'approved', ?, unixepoch())`).run(input.projectId, outsider.id, owner.id);
    expect(readProjectRisks(outsider, input.projectId)).toHaveLength(1);
    await expect(write(outsider, create, { ...input, expectedProjectVersion: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(write(member, create, { ...input, ownerUserId: owner.id, expectedProjectVersion: 1 }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(write(owner, create, { ...input, operationId: randomUUID(), ownerUserId: outsider.id, expectedProjectVersion: 1 }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(write(member, assign, roster)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(write(member, status, { ...target, status: "closed", note: "演练" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const change of [{ ownerUserId: outsider.id }, { collaboratorIds: [outsider.id] }, { collaboratorIds: [owner.id] }])
      await expect(write(owner, assign, { ...roster, ...change })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const note of [undefined, null, "", "  "])
      await expect(write(owner, status, { ...target, status: "closed", note })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const [name, args] of [[assign, roster], [update, { ...target, description: "不应写入" }],
      [status, { ...target, status: "closed", note: "已解决" }]] as const)
      await expect(write(owner, name, { ...args, projectId: otherId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(snapshot()).toEqual(before);
  });

  it("rechecks membership and account status on replay, and rejects soft-deleted risks", async () => {
    const { owner, member, input, membership, target } = await seeded();
    const patch = { ...target, description: "责任人编辑" };
    await write(member, update, patch);
    const before = snapshot();
    db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.id, membership)).run();
    await expect(write(member, update, patch)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(write(owner, assign, { ...target, expectedVersion: 1, ownerUserId: null, collaboratorIds: [member.id] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, owner.id)).run();
    await expect(write(owner, create, input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(snapshot()).toEqual(before);
    db.update(schema.users).set({ status: "approved" }).where(eq(schema.users.id, owner.id)).run();
    db.update(schema.projectRisks).set({ deletedAt: new Date() }).where(eq(schema.projectRisks.id, target.riskId)).run();
    const deleted = snapshot();
    await expect(write(owner, create, input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(write(owner, update, { ...patch, expectedVersion: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(snapshot()).toEqual(deleted);
    expect((await getProjectOverviewCounts(target.projectId)).openRisks).toBe(0);
  });

  it("rolls back a partially persisted roster instead of acknowledging an ignored collaborator", async () => {
    const { owner, member, target } = await seeded();
    const input = { ...target, ownerUserId: owner.id, collaboratorIds: [member.id] };
    const before = snapshot();
    sqlite.exec("CREATE TEMP TRIGGER skip_person BEFORE INSERT ON project_risk_collaborators BEGIN SELECT RAISE(IGNORE); END");
    await expect(write(owner, assign, input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(snapshot()).toEqual(before);
    sqlite.exec("DROP TRIGGER skip_person");
    await expect(write(owner, assign, input)).resolves.toMatchObject({
      result: { version: 1, collaboratorIds: [member.id], replayed: false },
    });
  });

  it("rolls back on Outbox failure and accepts a retry with the original UUID", async () => {
    const { owner, member, target } = await seeded();
    const input = { ...target, ownerUserId: owner.id, collaboratorIds: [member.id] };
    const before = snapshot();
    sqlite.exec("CREATE TEMP TRIGGER fail_risk_mcp BEFORE INSERT ON domain_outbox BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    const createAnother = { projectId: target.projectId, expectedProjectVersion: 1,
      operationId: randomUUID(), description: "未提交的合成风险" };
    for (const [name, args] of [
      [create, createAnother], [assign, input], [update, { ...target, likelihood: "low" }],
      [status, { ...target, status: "closed", note: "已完成" }],
    ] as const) {
      // Drizzle may wrap the SQLite exception. Require the injected fault, not just any rejection.
      await expect(write(owner, name, args).catch((error: unknown) => {
        throw error instanceof Error && error.cause instanceof Error ? error.cause : error;
      })).rejects.toThrow("synthetic failure");
      expect(snapshot()).toEqual(before);
    }
    expect((await getProjectOverviewCounts(target.projectId)).openRisks).toBe(1);
    sqlite.exec("DROP TRIGGER fail_risk_mcp");
    await expect(write(owner, assign, input)).resolves.toMatchObject({
      result: { version: 1, replayed: false, ownerUserId: owner.id, collaboratorIds: [member.id] },
    });
    const legacy = { riskId: target.riskId, expectedVersion: 1, ownerUserId: null, collaboratorIds: [] };
    expect(assignRiskPeople(owner, legacy)).toEqual({ riskId: target.riskId, version: 2, ownerUserId: null, collaboratorIds: [] });
    const final = snapshot();
    expect(final.events[2].uniqueKey).toBe(`project-risk:${target.riskId}:people:v2`);
    await expect(write(owner, assign, input)).resolves.toMatchObject({
      result: { version: 2, replayed: true, ownerUserId: null, collaboratorIds: [] },
    });
    expect(snapshot()).toEqual(final);
  });
});
