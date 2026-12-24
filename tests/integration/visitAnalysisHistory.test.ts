import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@db/schema";
import * as materialTables from "@db/repositories/customer/visitMaterialSchema";
import { VisitSummarySchema } from "@contracts/visitAnalysis";
import type { VisitMaterialReference } from "@contracts/visitMaterialOrganization";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const { join } = await import("node:path");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "visit-analysis-history-222.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, visitAiAnalysisEnabled: true } };
});
vi.mock("../../api/services/analysisWorker", () => ({ enqueueAnalysis: vi.fn() }));

import type { SessionUser } from "../../api/context";
import * as llm from "../../api/lib/llm";
import * as resources from "../../api/services/aiResources";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { appRouter } from "../../api/router";
import { runVisitAnalysis } from "../../api/services/analysisService";
import { claimAnalysisTask } from "../../api/services/analysisTaskStore";
import { enqueueAnalysis } from "../../api/services/analysisWorker";

const db = getDb(), sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const tables = await generateSQLiteDrizzleJson({
    ...Object.fromEntries(Object.entries(schema).filter(([name]) => name !== "evidenceLinks")),
    ...materialTables,
  });
  for (const statement of await generateSQLiteMigration(empty, tables)) sqlite.exec(statement);
  // Match the history relation in the current material-organization bootstrap.
  sqlite.exec(`CREATE TABLE customer_visit_analysis_history (
    summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
    material_version INTEGER NOT NULL, snapshot_json TEXT NOT NULL
  )`);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT visit_analysis_history"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(enqueueAnalysis).mockClear();
  sqlite.exec("ROLLBACK TO visit_analysis_history; RELEASE visit_analysis_history");
});
afterAll(() => sqlite.close());

function callerFor(user: SessionUser | null) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

async function fixture(material = materialV1) {
  const makeUser = (username: string) => db.insert(schema.users).values({
    username, status: "approved", role: "user", passwordHash: "fixture-not-used-for-login",
  }).returning().get();
  const owner = makeUser("visit-history-owner"), outsider = makeUser("visit-history-outsider");
  const api = callerFor(owner);
  const saved = await api.customer.saveVisitMaterials({
    submissionId: firstRequestId, newCustomerName: "虚构分析历史客户", content: material.content,
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const batches = await api.visitAnalysis.listMaterialBatches(visit);
  const otherVisit = await callerFor(outsider).customer.saveVisitMaterials({
    submissionId: firstRequestId, newCustomerName: "虚构其他客户", content: "其他客户的合成原文",
  });
  return {
    owner, outsider, api, visit, otherVisit,
    first: { ...visit, batchId: batches.batches[0].batchId, version: 1 },
  };
}

function model() {
  vi.spyOn(resources, "withAiActor").mockImplementation((_actorId, work) => work());
  return vi.spyOn(llm, "chatJson");
}

async function execute(taskId: number) {
  const claim = await claimAnalysisTask(taskId);
  expect(claim).not.toBeNull();
  await runVisitAnalysis(taskId, { version: claim!.version });
}

async function analyze(f: Awaited<ReturnType<typeof fixture>>, material: VisitMaterialReference, requestId = firstRequestId) {
  const task = await f.api.visitAnalysis.organizeMaterialBatch({ ...material, requestId });
  expect(enqueueAnalysis).toHaveBeenCalledWith(task.taskId);
  await execute(task.taskId);
  const saved = await f.api.visitAnalysis.getMaterialBatch(material);
  expect(saved).toMatchObject({ status: "done", taskId: task.taskId });
  const ref = { ...material, taskId: task.taskId, summaryId: saved.resultId! };
  return { ref, result: await f.api.visitAnalysis.materialResult(ref) };
}

const firstRequestId = "11111111-1111-4111-8111-111111111111";
const secondRequestId = "22222222-2222-4222-8222-222222222222";
const needV1 = "客户希望报告保留订单编号";
const needV2 = "客户希望报告保留签收时间";
const riskV1 = "原系统将在六月停用";
const riskV2 = "原系统改在九月停用";
const materialV1 = { version: 1, content: `合成会议 📝\n${needV1}。\n${riskV1}。` };
const materialV2 = { version: 2, content: `修订纪要 📝\n${riskV2}。\n${needV2}。` };

function modelSummary(need: string, risk: string) {
  return VisitSummarySchema.parse({
    customerSnapshot: `当时的客户摘要：${need}`,
    newNeeds: [{ content: `需求：${need}`, evidence: { quote: need } }],
    attitudeChanges: [],
    commitments: { byCustomer: [], byUs: [] },
    riskSignals: [{ content: `风险：${risk}`, evidence: { quote: risk } }],
    stageSuggestion: "核对范围",
  });
}

function expectedEvidence(material: typeof materialV1, quote: string) {
  const start = material.content.indexOf(quote);
  return { materialVersion: material.version, quote, start, end: start + quote.length };
}

describe("saved visit analysis history", () => {
  it("does not invent material history for a legacy summary or an unupgraded database", async () => {
    const f = await fixture();
    const api = f.api.visitAnalysisHistory;
    const legacy = db.insert(schema.visitSummaries).values({
      customerId: f.visit.visitId, version: 1, summaryJson: modelSummary(needV1, riskV1),
      promptVersion: "synthetic-legacy", model: "synthetic-model", inputHash: "synthetic-hash",
    }).returning().get();
    expect(await api.list({ visitId: f.visit.visitId })).toEqual([]);
    await expect(api.get({ visitId: f.visit.visitId, summaryId: legacy.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    sqlite.exec("DROP TABLE customer_visit_analysis_history");
    expect(await api.list({ visitId: f.visit.visitId })).toEqual([]);
    await expect(api.get({ visitId: f.visit.visitId, summaryId: legacy.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("hides saved snapshots after the visit is deleted and rejects invalid references", async () => {
    const f = await fixture();
    model().mockResolvedValue(modelSummary(needV1, riskV1) as never);
    const { ref } = await analyze(f, f.first);
    const api = f.api.visitAnalysisHistory;
    const [saved] = await api.list({ visitId: f.visit.visitId });
    expect(saved).toBeDefined();
    await expect(callerFor(null).visitAnalysisHistory.list({ visitId: f.visit.visitId }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(callerFor(null).visitAnalysisHistory.get({ visitId: f.visit.visitId, summaryId: saved.summaryId }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(api.list({ visitId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.get({ visitId: f.visit.visitId, summaryId: -1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(f.api.visitAnalysis.materialResult({ ...ref, customerGroupId: f.otherVisit.customerGroupId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    db.update(schema.customers).set({ source: "deleted" }).where(eq(schema.customers.id, f.visit.visitId)).run();
    expect(await api.list({ visitId: f.visit.visitId })).toEqual([]);
    await expect(api.get({ visitId: f.visit.visitId, summaryId: saved.summaryId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reopens each selected material version and preserves the first result through archive changes", async () => {
    const f = await fixture();
    const api = f.api;
    const visitId = f.visit.visitId;
    const summaryV1 = modelSummary(needV1, riskV1);
    const summaryV2 = modelSummary(needV2, riskV2);
    const chat = model().mockResolvedValueOnce(summaryV1 as never).mockResolvedValueOnce(summaryV2 as never);
    const mutableTranscript = "旧入口的可编辑原稿，不能用于指定材料版本的分析。";
    db.insert(schema.transcripts).values({ customerId: visitId, content: mutableTranscript, source: "paste" }).run();
    const visitCount = async () => (await api.customerGroup.list()).find(row => row.id === f.visit.customerGroupId)?.visitCount;
    expect(await visitCount()).toBe(1);

    const firstResult = await analyze(f, f.first);
    const reopened = callerFor(f.owner);
    const historyAfterFirst = await reopened.visitAnalysisHistory.list({ visitId });
    expect(historyAfterFirst).toEqual([{
      summaryId: expect.any(Number), analysisVersion: 1, materialVersion: 1, createdAt: expect.any(Date),
    }]);
    const [first] = historyAfterFirst;
    const firstRef = { visitId, summaryId: first.summaryId };
    expect(firstResult.ref.summaryId).toBe(first.summaryId);
    expect(await api.visitAnalysis.status({ taskId: firstResult.ref.taskId })).toMatchObject({ status: "done", resultId: first.summaryId });
    const savedV1 = await reopened.visitAnalysisHistory.get(firstRef);
    expect(savedV1).toMatchObject({
      ...first, visitId, customerGroupId: f.visit.customerGroupId, summary: summaryV1,
      candidates: [
        { id: "need:0", category: "need", evidence: expectedEvidence(materialV1, needV1) },
        { id: "risk:0", category: "risk", evidence: expectedEvidence(materialV1, riskV1) },
      ],
    });

    const secondMaterial = await api.visitAnalysis.appendVisitMaterials({
      ...f.visit, submissionId: secondRequestId, content: materialV2.content, fileName: "修订纪要.txt",
    });
    expect(secondMaterial.version).toBe(materialV2.version);
    const secondResult = await analyze(f, secondMaterial, secondRequestId);
    const replay = await api.visitAnalysis.organizeMaterialBatch({ ...secondMaterial, requestId: secondRequestId });
    expect(replay).toMatchObject({ taskId: secondResult.ref.taskId, done: true });
    expect(await claimAnalysisTask(replay.taskId)).toBeNull();
    expect(chat).toHaveBeenCalledTimes(2);
    for (const [index, material] of [materialV1, materialV2].entries()) {
      const messages = chat.mock.calls[index]?.[0];
      const prompt = messages?.find(message => message.role === "user")?.content;
      expect(prompt).toContain(`<transcript>\n${material.content}\n</transcript>`);
      expect(prompt).not.toContain(mutableTranscript);
    }
    const history = await reopened.visitAnalysisHistory.list({ visitId });
    expect(history).toHaveLength(2);
    const [second] = history;
    expect(second).toMatchObject({ analysisVersion: 2, materialVersion: 2 });
    expect(second.summaryId).not.toBe(first.summaryId);
    expect(history[1]).toEqual(first);
    expect(secondResult.ref.summaryId).toBe(second.summaryId);
    expect(await api.visitAnalysis.status({ taskId: secondResult.ref.taskId })).toMatchObject({ status: "done", resultId: second.summaryId });
    expect(await reopened.visitAnalysisHistory.get({ visitId, summaryId: second.summaryId })).toMatchObject({
      ...second, visitId, customerGroupId: f.visit.customerGroupId, summary: summaryV2,
      candidates: [
        { category: "need", evidence: expectedEvidence(materialV2, needV2) },
        { category: "risk", evidence: expectedEvidence(materialV2, riskV2) },
      ],
    });
    expect((await reopened.visitAnalysis.getMaterialBatch(f.first)).content).toBe(materialV1.content);
    expect((await reopened.visitAnalysis.getMaterialBatch(secondMaterial)).content).toBe(materialV2.content);
    expect(await reopened.visitAnalysisHistory.get(firstRef)).toEqual(savedV1);
    expect(await visitCount()).toBe(1);
    expect(await api.customerGroup.getBusinessState({ groupId: f.visit.customerGroupId }))
      .toMatchObject({ primaryBusinessState: "opportunity" });

    db.insert(schema.stages).values({ name: "合成项目阶段", order: 1, stageType: "project" }).run();
    await expect(api.customerGroup.setBusinessState({ groupId: f.visit.customerGroupId, primaryBusinessState: "project" }))
      .resolves.toMatchObject({ success: true, changed: true });
    expect(await api.customerGroup.getBusinessState({ groupId: f.visit.customerGroupId })).toMatchObject({ primaryBusinessState: "project" });
    const edited = { ...firstResult.result.summary, customerSnapshot: "人工修订" };
    const reviewed = await api.visitAnalysis.reviewMaterialResult({
      ...firstResult.ref, expectedTaskVersion: firstResult.result.taskVersion,
      expectedReviewToken: firstResult.result.reviewToken, summary: edited,
    });
    expect(reviewed).toMatchObject({ summary: edited, generatedSummary: summaryV1, candidates: savedV1.candidates, confirmState: "human_edited" });
    expect((await callerFor(f.owner).visitAnalysis.materialResult(firstResult.ref)).summary).toEqual(edited);
    expect(await callerFor(f.owner).visitAnalysisHistory.get(firstRef)).toEqual(savedV1);
    expect(await visitCount()).toBe(1);
    expect((await api.customerGroup.visits({ groupId: f.visit.customerGroupId })).map(row => row.id)).toEqual([visitId]);
    expect(db.select().from(schema.actionItems).all()).toEqual([]);

    const denied = callerFor(f.outsider).visitAnalysisHistory;
    await expect(denied.list({ visitId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(denied.get(firstRef)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(denied.get({ visitId: f.otherVisit.visitId, summaryId: first.summaryId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("discards an old execution after the same task has been claimed again", async () => {
    const material = { version: 1, content: `${needV1}；${needV1}。` };
    const f = await fixture(material);
    const task = await f.api.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId: firstRequestId });
    const firstClaim = await claimAnalysisTask(task.taskId);
    expect(firstClaim).not.toBeNull();
    const summary = modelSummary(needV1, riskV1);
    let finishFirst!: (value: typeof summary) => void;
    let announceFirst!: () => void;
    const delayed = new Promise<typeof summary>(resolve => { finishFirst = resolve; });
    const started = new Promise<void>(resolve => { announceFirst = resolve; });
    model().mockImplementationOnce(async () => {
      announceFirst();
      return delayed;
    }).mockResolvedValueOnce(summary as never);

    const first = runVisitAnalysis(task.taskId, { version: firstClaim!.version });
    await started;
    const api = f.api;
    const visitId = f.visit.visitId;
    let nextClaim: Awaited<ReturnType<typeof claimAnalysisTask>> | null = null;
    try {
      db.update(schema.analysisTasks).set({
        status: "pending",
        progress: 5,
        version: sql`${schema.analysisTasks.version} + 1`,
      }).where(eq(schema.analysisTasks.id, task.taskId)).run();
      nextClaim = await claimAnalysisTask(task.taskId);
      expect(nextClaim).not.toBeNull();
    } finally {
      finishFirst(summary);
      await first;
    }
    expect(await api.visitAnalysisHistory.list({ visitId })).toEqual([]);
    expect(await api.visitAnalysis.status({ taskId: task.taskId })).toMatchObject({
      status: "running", step: "loading", progress: 5, resultId: null,
    });
    await runVisitAnalysis(task.taskId, { version: nextClaim!.version });
    const versions = await api.visitAnalysisHistory.list({ visitId });
    expect(versions).toHaveLength(1);
    const summaryId = versions[0].summaryId;
    expect(await api.visitAnalysis.status({ taskId: task.taskId })).toMatchObject({
      status: "done", step: "done", progress: 100, resultId: summaryId,
    });
    const result = await api.visitAnalysisHistory.get({ visitId, summaryId });
    expect(result.candidates).toMatchObject([
      { category: "need", evidence: null },
      { category: "risk", evidence: null },
    ]);
  });

  it("rolls back the summary and action-item candidate when the analysis snapshot cannot be written", async () => {
    const f = await fixture();
    const task = await f.api.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId: firstRequestId });
    const summary = modelSummary(needV1, riskV1);
    summary.commitments.byCustomer.push({
      content: needV1, dueDate: null, evidence: { quote: needV1 }, suggestedRole: "technical",
      suggestedPriority: "normal", suggestionReason: "测试中的合成承诺", existingItemId: null,
    });
    model().mockResolvedValue(summary as never);
    sqlite.exec(`CREATE TEMP TRIGGER visit_history_write_failure BEFORE INSERT ON customer_visit_analysis_history
      BEGIN SELECT RAISE(ABORT, 'visit history fixture write failed'); END`);

    await execute(task.taskId);

    const api = f.api;
    expect(await api.visitAnalysisHistory.list({ visitId: f.visit.visitId })).toEqual([]);
    expect(await api.visitAnalysis.status({ taskId: task.taskId })).toMatchObject({ status: "failed", resultId: null });
    expect(db.select().from(schema.visitSummaries).where(eq(schema.visitSummaries.customerId, f.visit.visitId)).all()).toEqual([]);
    expect(db.select().from(schema.extractionCandidates).where(eq(schema.extractionCandidates.sourceVisitId, f.visit.visitId)).all()).toEqual([]);
    expect((await api.visitAnalysis.getMaterialBatch(f.first)).content).toBe(materialV1.content);
  });
});
