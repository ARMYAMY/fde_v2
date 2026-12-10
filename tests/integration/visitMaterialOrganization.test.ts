import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import * as materialTables from "@db/repositories/customer/visitMaterialSchema";
import { VisitSummarySchema } from "@contracts/visitAnalysis";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "material-resume-209.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, visitAiAnalysisEnabled: true } };
});
vi.mock("../../api/services/analysisWorker", () => ({ enqueueAnalysis: vi.fn() }));

import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { claimAnalysisTask } from "../../api/services/analysisTaskStore";
import { runVisitAnalysis } from "../../api/services/analysisService";
import { enqueueAnalysis } from "../../api/services/analysisWorker";
import * as llm from "../../api/lib/llm";
import * as resources from "../../api/services/aiResources";

const db = getDb();
const sqlite = getSqliteClient();
const original = "原版纪要：客户同意提供验收清单。\n保留空白、中文与Unicode：Ａ🙂e\u0301。";
const revised = "修订稿：增加设备联调，保留第一版原文。";
const requestId = "11111111-1111-4111-8111-111111111111";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...Object.fromEntries(Object.entries(schema).filter(([name]) => name !== "evidenceLinks")),
    ...materialTables,
  });
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  // Fixture only: the production bootstrap/upgrade is owned by the coordinator.
  sqlite.exec(`CREATE TABLE customer_visit_analysis_history (
    summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
    material_version INTEGER NOT NULL, snapshot_json TEXT NOT NULL
  )`);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT material_resume_209"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(enqueueAnalysis).mockClear();
  sqlite.exec("ROLLBACK TO material_resume_209; RELEASE material_resume_209");
});
afterAll(() => sqlite.close());

function actor(username: string) {
  const user = db.insert(schema.users).values({ username, status: "approved", passwordHash: "synthetic-not-used" }).returning().get();
  const caller = appRouter.createCaller({ user: { id: user.id, username, role: user.role, displayName: null }, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
  return { user, caller };
}
async function fixture() {
  const owner = actor("resume-owner");
  const viewer = actor("resume-viewer");
  const outsider = actor("resume-outsider");
  const saved = await owner.caller.customer.saveVisitMaterials({ submissionId: requestId, newCustomerName: "虚构版本客户", content: original });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const firstBatch = db.select().from(materialTables.visitMaterialBatches).where(eq(materialTables.visitMaterialBatches.visitId, saved.visitId)).get()!;
  const secondBatch = db.insert(materialTables.visitMaterialBatches).values({ visitId: saved.visitId, submissionId: "synthetic-second", requestHash: "synthetic-second", createdBy: owner.user.id }).returning().get();
  db.insert(materialTables.visitMaterials).values([
    { visitId: saved.visitId, version: 2, content: "第二批独立资料", requestHash: "synthetic-v2" },
    { visitId: saved.visitId, version: 3, content: revised, requestHash: "synthetic-v3" },
  ]).run();
  db.insert(materialTables.visitMaterialVersions).values([
    { visitId: saved.visitId, version: 2, batchId: secondBatch.id },
    { visitId: saved.visitId, version: 3, batchId: firstBatch.id },
  ]).run();
  db.insert(schema.groupRoleAssignments).values({ customerGroupId: saved.customerGroupId, userId: viewer.user.id, role: "observer", updatedBy: owner.user.id }).run();
  return { owner, viewer, outsider, visit, first: { ...visit, batchId: firstBatch.id, version: 1 }, newer: { ...visit, batchId: firstBatch.id, version: 3 }, second: { ...visit, batchId: secondBatch.id, version: 2 } };
}
function modelResult(text = "客户同意提供验收清单。") {
  return VisitSummarySchema.parse({ customerSnapshot: text, newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对", commitments: { byUs: [], byCustomer: [{ content: text, evidence: { quote: text }, dueDate: null, suggestedRole: "sales", suggestedPriority: "normal", suggestionReason: "合成验证", existingItemId: null }] } });
}
function model() {
  vi.spyOn(resources, "withAiActor").mockImplementation((_actorId, work) => work());
  return vi.spyOn(llm, "chatJson").mockResolvedValue(modelResult() as never);
}
async function execute(taskId: number) {
  const claim = await claimAnalysisTask(taskId);
  expect(claim).not.toBeNull();
  await runVisitAnalysis(taskId, { version: claim!.version });
}

describe("#209 fixed material identity and explicit organization", () => {
  it("reads two batches and non-contiguous old/new versions without scheduling or calling a model", async () => {
    const f = await fixture();
    const chat = model();
    const list = await f.owner.caller.visitAnalysis.listMaterialBatches(f.visit);
    expect(list.batches).toHaveLength(2);
    expect(list.batches.find(b => b.batchId === f.first.batchId)?.versions.map(v => v.version)).toEqual([3, 1]);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).content).toBe(original);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.second)).content).toBe("第二批独立资料");
    expect(chat).not.toHaveBeenCalled();
    expect(enqueueAnalysis).not.toHaveBeenCalled();
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(0);
  });

  it("keeps raw reading, organizing and review permissions separate and rejects foreign identities", async () => {
    const f = await fixture();
    const read = await f.viewer.caller.visitAnalysis.getMaterialBatch(f.first);
    expect(read).toMatchObject({ content: original, canOrganize: false, canReview: false });
    await expect(f.viewer.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.outsider.caller.visitAnalysis.getMaterialBatch(f.first)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.owner.caller.visitAnalysis.getMaterialBatch({ ...f.first, customerGroupId: f.visit.customerGroupId + 100 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(f.owner.caller.visitAnalysis.getMaterialBatch({ ...f.first, batchId: f.second.batchId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("deduplicates double submits and response-loss replays without adding visits", async () => {
    const f = await fixture();
    const before = db.select().from(schema.customers).all().length;
    const [a, b] = await Promise.all([f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId }), f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId })]);
    expect(a.taskId).toBe(b.taskId);
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(1);
    expect(db.select().from(schema.customers).all()).toHaveLength(before);
    await expect(f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.second, requestId })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("saves the chosen text, candidates, snapshot and result pointer together, without replacing a newer version", async () => {
    const f = await fixture();
    const chat = model();
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    await execute(run.taskId);
    expect(JSON.stringify(chat.mock.calls[0])).toContain(original.replaceAll("\n", "\\n"));
    const restored = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
    expect(restored).toMatchObject({ status: "done", taskId: run.taskId });
    const result = await f.owner.caller.visitAnalysis.materialResult({ ...f.first, summaryId: restored.resultId! });
    expect(result.materialVersion).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].evidence?.quote).toBe("客户同意提供验收清单。");
    await expect(f.owner.caller.visitAnalysis.materialResult({ ...f.newer, summaryId: restored.resultId! })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.newer)).content).toBe(revised);
    expect(db.select().from(schema.actionItems).all()).toHaveLength(0);
  });

  it("retries the same failed task using its execution version and preserves done replays", async () => {
    const f = await fixture();
    const chat = model().mockRejectedValueOnce(new Error("synthetic provider failure"));
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    await execute(run.taskId);
    const failed = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
    expect(failed.status).toBe("failed");
    const retryInput = { ...f.first, requestId, expectedTaskVersion: failed.taskVersion! };
    const retried = await f.owner.caller.visitAnalysis.organizeMaterialBatch(retryInput);
    expect(retried.taskId).toBe(run.taskId);
    await execute(retried.taskId);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).status).toBe("done");
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(1);
    expect(chat).toHaveBeenCalledTimes(2);
    expect((await f.owner.caller.visitAnalysis.organizeMaterialBatch(retryInput)).done).toBe(true);
  });

  it("refuses an old retry version after a second failed execution", async () => {
    const f = await fixture(); model().mockRejectedValue(new Error("synthetic provider failure"));
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    await execute(run.taskId);
    const failed = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
    const intent = { ...f.first, requestId, expectedTaskVersion: failed.taskVersion! };
    await f.owner.caller.visitAnalysis.organizeMaterialBatch(intent);
    await execute(run.taskId);
    await expect(f.owner.caller.visitAnalysis.organizeMaterialBatch(intent)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(1);
  });

  it("fences an obsolete worker claim before it can read the new execution as its own", async () => {
    const f = await fixture(); const chat = model();
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    const first = await claimAnalysisTask(run.taskId);
    db.update(schema.analysisTasks).set({ status: "pending", version: sql`${schema.analysisTasks.version} + 1` }).where(eq(schema.analysisTasks.id, run.taskId)).run();
    const second = await claimAnalysisTask(run.taskId);
    await runVisitAnalysis(run.taskId, { version: first!.version });
    expect(chat).not.toHaveBeenCalled();
    expect(db.select().from(schema.analysisTasks).where(eq(schema.analysisTasks.id, run.taskId)).get()?.version).toBe(second!.version);
    await runVisitAnalysis(run.taskId, { version: second!.version });
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).status).toBe("done");
  });

  it("rechecks the initiator before committing a model result", async () => {
    const f = await fixture();
    model().mockImplementationOnce(async () => {
      db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.owner.user.id)).run();
      return modelResult() as never;
    });
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    await execute(run.taskId);
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(0);
    expect(db.select().from(schema.extractionCandidates).all()).toHaveLength(0);
    expect(db.select().from(schema.analysisTasks).where(eq(schema.analysisTasks.id, run.taskId)).get()?.status).toBe("failed");
    await expect(f.outsider.caller.visitAnalysis.status({ taskId: run.taskId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([false, true])("rejects a late old execution after reclaim (old failure=%s)", async oldFails => {
    const f = await fixture();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const chat = model().mockImplementationOnce(async () => { entered(); await gate; if (oldFails) throw new Error("late failure"); return modelResult("旧执行输出") as never; });
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    const old = execute(run.taskId);
    await started;
    db.update(schema.analysisTasks).set({ status: "failed", version: sql`${schema.analysisTasks.version} + 1` }).where(eq(schema.analysisTasks.id, run.taskId)).run();
    const failed = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
    await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId, expectedTaskVersion: failed.taskVersion! });
    await execute(run.taskId);
    release(); await old;
    const task = db.select().from(schema.analysisTasks).where(eq(schema.analysisTasks.id, run.taskId)).get()!;
    expect(task.status).toBe("done");
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(1);
    expect(JSON.stringify(db.select().from(schema.visitSummaries).all())).not.toContain("旧执行输出");
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("rolls back result and candidates when the real SQLite snapshot insert fails", async () => {
    const f = await fixture(); model();
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
    sqlite.exec("CREATE TRIGGER fixture_snapshot_failure BEFORE INSERT ON customer_visit_analysis_history BEGIN SELECT RAISE(ABORT, 'synthetic snapshot failure'); END");
    await execute(run.taskId);
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(0);
    expect(db.select().from(schema.extractionCandidates).all()).toHaveLength(0);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first))).toMatchObject({ status: "failed", resultId: null });
  });

  it("does not create a task if its persistent binding cannot be written", async () => {
    const f = await fixture();
    sqlite.exec("CREATE TRIGGER fixture_binding_failure BEFORE INSERT ON customer_visit_material_runs BEGIN SELECT RAISE(ABORT, 'synthetic binding failure'); END");
    await expect(f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId })).rejects.toThrow();
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(0);
    expect(enqueueAnalysis).not.toHaveBeenCalled();
  });

  it("requires a controlled upgrade and never creates absent tables during a request", async () => {
    const f = await fixture();
    sqlite.exec("DROP TABLE customer_visit_material_runs");
    await expect(f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='customer_visit_material_runs'").get()).toBeUndefined();
  });
});
