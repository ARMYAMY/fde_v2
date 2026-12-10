import { readFileSync } from "node:fs";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@db/schema";
import { VisitSummarySchema } from "@contracts/visitAnalysis";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import type { SessionUser } from "../../api/context";
import * as llm from "../../api/lib/llm";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { appRouter } from "../../api/router";
import { runVisitAnalysis } from "../../api/services/analysisService";

const db = getDb(), sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const tables = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, tables)) sqlite.exec(statement);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/customer-visit-analysis-history.sql", import.meta.url), "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT visit_analysis_history"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO visit_analysis_history; RELEASE visit_analysis_history");
});
afterAll(() => sqlite.close());

function callerFor(user: SessionUser | null) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

function fixture() {
  const makeUser = (username: string) => db.insert(schema.users).values({
    username, status: "approved", role: "user", passwordHash: "fixture-not-used-for-login",
  }).returning().get();
  const owner = makeUser("visit-history-owner"), outsider = makeUser("visit-history-outsider");
  const makeVisit = (slug: string, userId: number) => {
    const group = db.insert(schema.customerGroups).values({ name: slug, normalizedName: slug }).returning().get();
    const visit = db.insert(schema.customers).values({
      slug, name: group.name, data: {}, userId, customerGroupId: group.id,
    }).returning().get();
    return { group, visit };
  };
  return {
    ...makeVisit("synthetic-visit-history", owner.id),
    otherVisit: makeVisit("synthetic-other-visit", outsider.id).visit,
    owner,
    outsider,
  };
}

function taskFor(f: ReturnType<typeof fixture>) {
  return db.insert(schema.analysisTasks).values({
    type: "visit_analysis", customerId: f.visit.id, customerGroupId: f.group.id,
    createdBy: f.owner.id, status: "running",
  }).returning().get();
}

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
    const f = fixture();
    const api = callerFor(f.owner).visitAnalysisHistory;
    const legacy = db.insert(schema.visitSummaries).values({
      customerId: f.visit.id, version: 1, summaryJson: modelSummary(needV1, riskV1),
      promptVersion: "synthetic-legacy", model: "synthetic-model", inputHash: "synthetic-hash",
    }).returning().get();
    expect(await api.list({ visitId: f.visit.id })).toEqual([]);
    await expect(api.get({ visitId: f.visit.id, summaryId: legacy.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    sqlite.exec("DROP TABLE customer_visit_analysis_history");
    expect(await api.list({ visitId: f.visit.id })).toEqual([]);
    await expect(api.get({ visitId: f.visit.id, summaryId: legacy.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("hides saved snapshots after the visit is deleted and rejects invalid references", async () => {
    const f = fixture();
    const task = taskFor(f);
    vi.spyOn(llm, "chatJson").mockResolvedValue(modelSummary(needV1, riskV1));
    await runVisitAnalysis(task.id, materialV1);
    const api = callerFor(f.owner).visitAnalysisHistory;
    const [saved] = await api.list({ visitId: f.visit.id });
    expect(saved).toBeDefined();
    await expect(callerFor(null).visitAnalysisHistory.list({ visitId: f.visit.id }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(callerFor(null).visitAnalysisHistory.get({ visitId: f.visit.id, summaryId: saved.summaryId }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(api.list({ visitId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.get({ visitId: f.visit.id, summaryId: -1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    db.update(schema.customers).set({ source: "deleted" }).where(eq(schema.customers.id, f.visit.id)).run();
    expect(await api.list({ visitId: f.visit.id })).toEqual([]);
    await expect(api.get({ visitId: f.visit.id, summaryId: saved.summaryId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reopens each selected material version and preserves the first result through archive changes", async () => {
    const f = fixture();
    const api = callerFor(f.owner);
    const visitId = f.visit.id;
    const summaryV1 = modelSummary(needV1, riskV1);
    const summaryV2 = modelSummary(needV2, riskV2);
    const model = vi.spyOn(llm, "chatJson").mockResolvedValueOnce(summaryV1).mockResolvedValueOnce(summaryV2);
    const mutableTranscript = "旧入口的可编辑原稿，不能用于指定材料版本的分析。";
    db.insert(schema.transcripts).values({ customerId: visitId, content: mutableTranscript, source: "paste" }).run();
    const visitCount = async () => (await api.customerGroup.list()).find(row => row.id === f.group.id)?.visitCount;
    expect(await visitCount()).toBe(1);

    const firstTask = taskFor(f);
    await runVisitAnalysis(firstTask.id, materialV1);

    const reopened = callerFor(f.owner);
    const historyAfterFirst = await reopened.visitAnalysisHistory.list({ visitId });
    expect(historyAfterFirst).toEqual([{
      summaryId: expect.any(Number), analysisVersion: 1, materialVersion: 1, createdAt: expect.any(Date),
    }]);
    const [first] = historyAfterFirst;
    const firstRef = { visitId, summaryId: first.summaryId };
    expect(await api.visitAnalysis.status({ taskId: firstTask.id })).toMatchObject({ status: "done", resultId: first.summaryId });
    const savedV1 = await reopened.visitAnalysisHistory.get(firstRef);
    expect(savedV1).toMatchObject({
      ...first, visitId, customerGroupId: f.group.id, summary: summaryV1,
      candidates: [
        { id: expect.any(String), category: "need", evidence: expectedEvidence(materialV1, needV1) },
        { id: expect.any(String), category: "risk", evidence: expectedEvidence(materialV1, riskV1) },
      ],
    });

    const secondTask = taskFor(f);
    await runVisitAnalysis(secondTask.id, materialV2);
    await runVisitAnalysis(secondTask.id, materialV2);
    expect(model).toHaveBeenCalledTimes(2);
    for (const [index, material] of [materialV1, materialV2].entries()) {
      const messages = model.mock.calls[index]?.[0];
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
    expect(await api.visitAnalysis.status({ taskId: secondTask.id })).toMatchObject({ status: "done", resultId: second.summaryId });
    expect(await reopened.visitAnalysisHistory.get({ visitId, summaryId: second.summaryId })).toMatchObject({
      ...second, visitId, customerGroupId: f.group.id, summary: summaryV2,
      candidates: [
        { category: "need", evidence: expectedEvidence(materialV2, needV2) },
        { category: "risk", evidence: expectedEvidence(materialV2, riskV2) },
      ],
    });
    expect(await reopened.visitAnalysisHistory.get(firstRef)).toEqual(savedV1);
    expect(await visitCount()).toBe(1);
    expect(await api.customerGroup.getBusinessState({ groupId: f.group.id }))
      .toMatchObject({ primaryBusinessState: "opportunity" });

    db.insert(schema.stages).values({ name: "合成项目阶段", order: 1, stageType: "project" }).run();
    await expect(api.customerGroup.setBusinessState({ groupId: f.group.id, primaryBusinessState: "project" }))
      .resolves.toMatchObject({ success: true, changed: true });
    expect(await api.customerGroup.getBusinessState({ groupId: f.group.id })).toMatchObject({ primaryBusinessState: "project" });
    await api.visitAnalysis.confirm({ summaryId: first.summaryId, action: "confirm", editedSummary: { customerSnapshot: "人工修订" } });
    expect(await callerFor(f.owner).visitAnalysisHistory.get(firstRef)).toEqual(savedV1);
    expect(await visitCount()).toBe(1);
    expect((await api.customerGroup.visits({ groupId: f.group.id })).map(row => row.id)).toEqual([visitId]);
    expect(db.select().from(schema.actionItems).all()).toEqual([]);

    const denied = callerFor(f.outsider).visitAnalysisHistory;
    await expect(denied.list({ visitId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(denied.get(firstRef)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(denied.get({ visitId: f.otherVisit.id, summaryId: first.summaryId }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("discards an old execution after the same task has been claimed again", async () => {
    const f = fixture();
    const task = taskFor(f);
    const material = { version: 1, content: `${needV1}；${needV1}。` };
    const summary = modelSummary(needV1, riskV1);
    let finishFirst!: (value: typeof summary) => void;
    let announceFirst!: () => void;
    const delayed = new Promise<typeof summary>(resolve => { finishFirst = resolve; });
    const started = new Promise<void>(resolve => { announceFirst = resolve; });
    vi.spyOn(llm, "chatJson").mockImplementationOnce(async () => {
      announceFirst();
      return delayed;
    }).mockResolvedValueOnce(summary);

    const first = runVisitAnalysis(task.id, material);
    await started;
    const api = callerFor(f.owner);
    const visitId = f.visit.id;
    try {
      db.update(schema.analysisTasks).set({
        step: "loading",
        progress: 5,
        version: sql`${schema.analysisTasks.version} + 2`,
      }).where(eq(schema.analysisTasks.id, task.id)).run();
    } finally {
      finishFirst(summary);
      await first;
    }
    expect(await api.visitAnalysisHistory.list({ visitId })).toEqual([]);
    expect(await api.visitAnalysis.status({ taskId: task.id })).toMatchObject({
      status: "running", step: "loading", progress: 5, resultId: null,
    });
    await runVisitAnalysis(task.id, material);
    const versions = await api.visitAnalysisHistory.list({ visitId });
    expect(versions).toHaveLength(1);
    const summaryId = versions[0].summaryId;
    expect(await api.visitAnalysis.status({ taskId: task.id })).toMatchObject({
      status: "done", step: "done", progress: 100, resultId: summaryId,
    });
    const result = await api.visitAnalysisHistory.get({ visitId, summaryId });
    expect(result.candidates).toMatchObject([
      { category: "need", evidence: null },
      { category: "risk", evidence: null },
    ]);
  });

  it("rolls back the summary and action-item candidate when the analysis snapshot cannot be written", async () => {
    const f = fixture();
    const task = taskFor(f);
    const summary = modelSummary(needV1, riskV1);
    summary.commitments.byCustomer.push({
      content: needV1, dueDate: null, evidence: { quote: needV1 }, suggestedRole: "technical",
      suggestedPriority: "normal", suggestionReason: "测试中的合成承诺", existingItemId: null,
    });
    vi.spyOn(llm, "chatJson").mockResolvedValue(summary);
    sqlite.exec(`CREATE TEMP TRIGGER visit_history_write_failure BEFORE INSERT ON customer_visit_analysis_history
      BEGIN SELECT RAISE(ABORT, 'visit history fixture write failed'); END`);

    await runVisitAnalysis(task.id, materialV1);

    const api = callerFor(f.owner);
    expect(await api.visitAnalysisHistory.list({ visitId: f.visit.id })).toEqual([]);
    expect(await api.visitAnalysis.status({ taskId: task.id })).toMatchObject({ status: "failed", resultId: null });
    expect(db.select().from(schema.visitSummaries).where(eq(schema.visitSummaries.customerId, f.visit.id)).all()).toEqual([]);
    expect(db.select().from(schema.extractionCandidates).where(eq(schema.extractionCandidates.sourceVisitId, f.visit.id)).all()).toEqual([]);
  });
});
