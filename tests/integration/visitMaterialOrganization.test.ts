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
import { locateEvidence, runVisitAnalysis } from "../../api/services/analysisService";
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
  const second = await owner.caller.visitAnalysis.appendVisitMaterials({ ...visit, submissionId: "22222222-2222-4222-8222-222222222222", content: "第二批独立资料" });
  // A registered revision fixture exercises sparse versions within one batch.
  // The append API creates a new batch; a same-batch revision writer is separate.
  db.insert(materialTables.visitMaterials).values({ visitId: saved.visitId, version: 3, content: revised, requestHash: "synthetic-v3" }).run();
  db.insert(materialTables.visitMaterialVersions).values({ visitId: saved.visitId, version: 3, batchId: firstBatch.id }).run();
  db.insert(schema.groupRoleAssignments).values({ customerGroupId: saved.customerGroupId, userId: viewer.user.id, role: "observer", updatedBy: owner.user.id }).run();
  return { owner, viewer, outsider, visit, first: { ...visit, batchId: firstBatch.id, version: 1 }, newer: { ...visit, batchId: firstBatch.id, version: 3 }, second };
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

async function completed() {
  const f = await fixture();
  const chat = model();
  const task = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
  await execute(task.taskId);
  const material = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
  const ref = { ...f.first, taskId: task.taskId, summaryId: material.resultId! };
  const result = await f.owner.caller.visitAnalysis.materialResult(ref);
  return { ...f, ref, result, chat };
}

function protectedRecords() {
  return {
    visits: db.select().from(schema.customers).all(),
    tasks: db.select().from(schema.analysisTasks).all(),
    candidates: db.select().from(schema.extractionCandidates).all(),
    actions: db.select().from(schema.actionItems).all(),
    materials: db.select().from(materialTables.visitMaterials).all(),
    history: sqlite.prepare("SELECT * FROM customer_visit_analysis_history ORDER BY summary_id").all(),
  };
}

describe("#78 append materials to the existing visit", () => {
  const submissionId = "33333333-3333-4333-8333-333333333333";

  it("allocates visit-wide versions, preserves Unicode bytes and replays the same submission without organizing", async () => {
    const f = await fixture(); const chat = model();
    const visits = db.select().from(schema.customers).all();
    const input = { ...f.visit, submissionId, content: `  补录Ａ🙂e\u0301\n${original}\n `, fileName: "第二次.txt", participants: "虚构参与人" };
    const [first, replay] = await Promise.all([f.owner.caller.visitAnalysis.appendVisitMaterials(input), f.owner.caller.visitAnalysis.appendVisitMaterials(input)]);
    expect(first).toEqual(replay);
    expect(first.version).toBe(4);
    expect(first.batchId).not.toBe(f.first.batchId);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(first)).content).toBe(input.content);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).content).toBe(original);
    await expect(f.owner.caller.visitAnalysis.appendVisitMaterials({ ...input, content: input.content + "不同" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(f.owner.caller.visitAnalysis.appendVisitMaterials({ ...input, fileName: "不同.txt" })).rejects.toMatchObject({ code: "CONFLICT" });
    const next = await f.owner.caller.visitAnalysis.appendVisitMaterials({ ...input, submissionId: "44444444-4444-4444-8444-444444444444" });
    expect(next.version).toBe(5);
    expect(db.select().from(schema.customers).all()).toEqual(visits);
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(0);
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(0);
    expect(chat).not.toHaveBeenCalled();
    expect(enqueueAnalysis).not.toHaveBeenCalled();
  });

  it("requires both raw-data access and maintenance permission and rejects a foreign visit", async () => {
    const f = await fixture();
    const input = { ...f.visit, submissionId, content: "补录资料" };
    await expect(f.viewer.caller.visitAnalysis.appendVisitMaterials(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.outsider.caller.visitAnalysis.appendVisitMaterials(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.owner.caller.visitAnalysis.appendVisitMaterials({ ...input, customerGroupId: input.customerGroupId + 100 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.select().from(materialTables.visitMaterialBatches).all()).toHaveLength(2);
  });

  it("rolls back the new batch and body if version binding fails in SQLite", async () => {
    const f = await fixture();
    sqlite.exec("CREATE TRIGGER fixture_append_failure BEFORE INSERT ON customer_visit_material_versions BEGIN SELECT RAISE(ABORT, 'synthetic append failure'); END");
    await expect(f.owner.caller.visitAnalysis.appendVisitMaterials({ ...f.visit, submissionId, content: "补录资料" })).rejects.toThrow();
    expect(db.select().from(materialTables.visitMaterialBatches).all()).toHaveLength(2);
    expect(db.select().from(materialTables.visitMaterials).all()).toHaveLength(3);
    sqlite.exec("DROP TRIGGER fixture_append_failure");
    expect((await f.owner.caller.visitAnalysis.appendVisitMaterials({ ...f.visit, submissionId, content: "补录资料" })).version).toBe(4);
  });

  it("never recreates the original materials table during a legacy save", async () => {
    const owner = actor("missing-material-owner");
    // Remove dependent empty relations first; no application code creates DDL.
    sqlite.exec("DROP TABLE customer_visit_material_runs; DROP TABLE customer_visit_material_versions; DROP TABLE customer_visit_material_batches; DROP TABLE customer_visit_materials");
    await expect(owner.caller.customer.saveVisitMaterials({ submissionId, newCustomerName: "虚构未升级客户", content: "原文" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='customer_visit_materials'").get()).toBeUndefined();
    expect(db.select().from(schema.customers).all()).toHaveLength(0);
  });
});

describe("#209 review the fixed result on the original visit", () => {
  it("edits only the original summary and keeps immutable generation and formal records intact", async () => {
    const f = await completed();
    const before = protectedRecords();
    const summary = { ...f.result.summary, customerSnapshot: "人工核对后的纪要" };
    const intent = { ...f.ref, summary, expectedTaskVersion: f.result.taskVersion, expectedReviewToken: f.result.reviewToken };
    const reviewed = await f.owner.caller.visitAnalysis.reviewMaterialResult(intent);
    expect(reviewed).toMatchObject({ summary, confirmState: "human_edited", taskId: f.ref.taskId, summaryId: f.ref.summaryId });
    expect(reviewed.reviewToken).not.toBe(f.result.reviewToken);
    expect(reviewed.generatedSummary).toEqual(f.result.generatedSummary);
    expect(reviewed.candidates).toEqual(f.result.candidates);
    expect(protectedRecords()).toEqual(before);
    const row = db.select().from(schema.visitSummaries).get()!;
    expect(row).toMatchObject({ customerId: f.visit.visitId, isCurrent: 0, confirmState: "human_edited" });
    expect(db.select().from(schema.visitSummaries).all()).toHaveLength(1);
    expect(await f.owner.caller.visitAnalysis.reviewMaterialResult(intent)).toEqual(reviewed);
    expect(f.chat).toHaveBeenCalledTimes(1);
  });

  it("confirms unchanged output, replays a lost response and rejects different stale edits", async () => {
    const f = await completed();
    const intent = { ...f.ref, summary: f.result.summary, expectedTaskVersion: f.result.taskVersion, expectedReviewToken: f.result.reviewToken };
    const confirmed = await f.owner.caller.visitAnalysis.reviewMaterialResult(intent);
    expect(confirmed.confirmState).toBe("human_confirmed");
    expect(await f.owner.caller.visitAnalysis.reviewMaterialResult(intent)).toEqual(confirmed);
    await expect(f.owner.caller.visitAnalysis.reviewMaterialResult({ ...intent, summary: { ...intent.summary, customerSnapshot: "过期编辑" } })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(f.owner.caller.visitAnalysis.reviewMaterialResult({ ...intent, expectedTaskVersion: f.result.taskVersion + 1, expectedReviewToken: confirmed.reviewToken })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("allows only one of two competing edits from the same token", async () => {
    const f = await completed();
    const intent = { ...f.ref, expectedTaskVersion: f.result.taskVersion, expectedReviewToken: f.result.reviewToken };
    const results = await Promise.allSettled(["甲的核对", "乙的核对"].map(customerSnapshot => f.owner.caller.visitAnalysis.reviewMaterialResult({ ...intent, summary: { ...f.result.summary, customerSnapshot } })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason.code).toBe("CONFLICT");
  });

  it("rechecks review access and rejects wrong result, task, material, and customer identities", async () => {
    const f = await completed();
    expect((await f.viewer.caller.visitAnalysis.materialResult(f.ref)).canReview).toBe(false);
    const intent = { ...f.ref, summary: f.result.summary, expectedTaskVersion: f.result.taskVersion, expectedReviewToken: f.result.reviewToken };
    await expect(f.viewer.caller.visitAnalysis.reviewMaterialResult(intent)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.outsider.caller.visitAnalysis.materialResult(f.ref)).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const invalid of [{ ...f.ref, taskId: f.ref.taskId + 100 }, { ...f.ref, summaryId: f.ref.summaryId + 100 }, { ...f.ref, batchId: f.second.batchId }, { ...f.newer, taskId: f.ref.taskId, summaryId: f.ref.summaryId }, { ...f.ref, customerGroupId: f.visit.customerGroupId + 100 }]) {
      await expect(f.owner.caller.visitAnalysis.materialResult(invalid)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const confirmed = await f.owner.caller.visitAnalysis.reviewMaterialResult(intent);
    // Assigning a project manager changes who can review, while the creator
    // retains raw reading and maintenance access. Even an idempotent replay is denied.
    db.insert(schema.groupRoleAssignments).values({ customerGroupId: f.visit.customerGroupId, userId: f.viewer.user.id, role: "project_manager", updatedBy: f.owner.user.id }).run();
    expect((await f.owner.caller.visitAnalysis.listMaterialBatches(f.visit)).canOrganize).toBe(true);
    await expect(f.owner.caller.visitAnalysis.reviewMaterialResult({ ...intent, expectedReviewToken: confirmed.reviewToken })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rolls back review updates on a real SQLite failure and refuses a task that is no longer done", async () => {
    const f = await completed();
    const intent = { ...f.ref, summary: { ...f.result.summary, customerSnapshot: "人工编辑" }, expectedTaskVersion: f.result.taskVersion, expectedReviewToken: f.result.reviewToken };
    const before = protectedRecords();
    sqlite.exec("CREATE TRIGGER fixture_review_failure BEFORE UPDATE ON visit_summaries BEGIN SELECT RAISE(ABORT, 'synthetic review failure'); END");
    await expect(f.owner.caller.visitAnalysis.reviewMaterialResult(intent)).rejects.toThrow();
    expect(await f.owner.caller.visitAnalysis.materialResult(f.ref)).toEqual(f.result);
    expect(protectedRecords()).toEqual(before);
    db.update(schema.analysisTasks).set({ status: "pending" }).where(eq(schema.analysisTasks.id, f.ref.taskId)).run();
    await expect(f.owner.caller.visitAnalysis.reviewMaterialResult(intent)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("#209 fixed material identity and explicit organization", () => {
  it("reads two batches and non-contiguous old/new versions without scheduling or calling a model", async () => {
    const f = await fixture();
    const chat = model();
    const list = await f.owner.caller.visitAnalysis.listMaterialBatches(f.visit);
    expect(list.batches).toHaveLength(2);
    expect(list.visit).toMatchObject({ id: f.visit.visitId, customerGroupId: f.visit.customerGroupId, name: "虚构版本客户" });
    expect(list.visit.slug).toBeTruthy();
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
    const result = await f.owner.caller.visitAnalysis.materialResult({ ...f.first, taskId: run.taskId, summaryId: restored.resultId! });
    expect(result.materialVersion).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].evidence?.quote).toBe("客户同意提供验收清单。");
    await expect(f.owner.caller.visitAnalysis.materialResult({ ...f.newer, taskId: run.taskId, summaryId: restored.resultId! })).rejects.toMatchObject({ code: "NOT_FOUND" });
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

describe("#223 complete exact evidence on fixed materials", () => {
  const sharedPrefix = "同一前缀".repeat(15);
  const longQuote = `${sharedPrefix}客户提供完整验收清单`;
  const prefix = "前言😀\r\n";
  const samePrefixFirst = `${sharedPrefix}旧结论。\r\n`;
  const unicodeQuote = "设备🙂\r\n由客户验收";

  it.each([
    { name: "full quote longer than 60 units", content: `${prefix}${longQuote}。`, quote: longQuote, start: prefix.length },
    { name: "two 60-unit prefixes with different suffixes", content: `${samePrefixFirst}${sharedPrefix}新结论。`, quote: `${sharedPrefix}新结论`, start: samePrefixFirst.length },
    { name: "exact surrounding punctuation", content: "前言“客户同意提供清单。”结语", quote: "“客户同意提供清单。”", start: 2 },
    { name: "CRLF and astral Unicode", content: `${prefix}${unicodeQuote}。\r\n`, quote: unicodeQuote, start: prefix.length },
    { name: "repeated full quote", content: "客户提供清单。客户提供清单。", quote: "客户提供清单。", start: null },
    { name: "overlapping full quote", content: "哈哈哈", quote: "哈哈", start: null },
    { name: "extra punctuation absent from the material", content: "客户同意提供清单。", quote: "“客户同意提供清单。”", start: null },
    { name: "different line ending", content: "第一行\r\n第二行", quote: "第一行\n第二行", start: null },
    { name: "missing full quote", content: "客户仍在确认资料。", quote: "客户已提供清单。", start: null },
  ])("keeps the immutable snapshot and persisted candidate evidence consistent: $name", async ({ content, quote, start }) => {
    const f = await fixture();
    const ref = await f.owner.caller.visitAnalysis.appendVisitMaterials({
      ...f.visit, submissionId: "55555555-5555-4555-8555-555555555555", content, fileName: "合成引文材料.txt",
    });
    model().mockResolvedValueOnce(modelResult(quote) as never);
    const run = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...ref, requestId });
    await execute(run.taskId);
    const material = await f.owner.caller.visitAnalysis.getMaterialBatch(ref);
    expect(material).toMatchObject({ status: "done", content });
    const result = await f.owner.caller.visitAnalysis.materialResult({ ...ref, taskId: run.taskId, summaryId: material.resultId! });
    const expected = start === null ? null : { materialVersion: ref.version, quote, start, end: start + quote.length };
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ id: "commitment:customer:0", evidence: expected });
    expect((await f.owner.caller.visitAnalysisHistory.get({ visitId: ref.visitId, summaryId: result.summaryId })).candidates).toEqual(result.candidates);

    const persisted = db.select().from(schema.extractionCandidates)
      .where(eq(schema.extractionCandidates.sourceSummaryId, result.summaryId)).all();
    if (expected) {
      expect(persisted).toHaveLength(1);
      expect(persisted[0]).toMatchObject({
        sourceVisitId: ref.visitId, sourceSummaryId: result.summaryId,
        evidenceQuote: expected.quote, evidenceStart: expected.start, evidenceEnd: expected.end,
      });
      expect(material.content.slice(persisted[0].evidenceStart!, persisted[0].evidenceEnd!)).toBe(quote);
    } else {
      expect(persisted).toHaveLength(0);
    }
    expect(db.select().from(schema.actionItems).all()).toHaveLength(0);
    expect((await f.owner.caller.visitAnalysis.getMaterialBatch(f.first)).content).toBe(original);
  });

  it("preserves the legacy public locator's prefix, punctuation and first-match behavior", () => {
    expect(locateEvidence(`${prefix}${longQuote}。`, longQuote)).toEqual({ start: prefix.length, end: prefix.length + 60 });
    expect(locateEvidence("客户提供清单。", "“客户提供清单。”")).toEqual({ start: 0, end: "客户提供清单".length });
    expect(locateEvidence("哈哈哈", "哈哈")).toEqual({ start: 0, end: 2 });
  });
});
