import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { and, eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import * as materialTables from "@db/repositories/customer/visitMaterialSchema";
import { VisitSummarySchema, type VisitSummary, type ActionItemCandidatePayload } from "@contracts/visitAnalysis";
import type { CommitmentReviewDecision, CommitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import type { VisitMaterialReference } from "@contracts/visitMaterialOrganization";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "commitment-acceptance-352.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, visitAiAnalysisEnabled: true } };
});
vi.mock("../../api/services/analysisWorker", () => ({ enqueueAnalysis: vi.fn() }));

import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { claimAnalysisTask } from "../../api/services/analysisTaskStore";
import { runVisitAnalysis } from "../../api/services/analysisService";
import { enqueueAnalysis } from "../../api/services/analysisWorker";
import { makeActionItemFingerprint } from "../../api/services/candidateDedupe";
import { readMaterialCandidatesIn, reviewCommitmentsIn } from "../../api/application/customer/commitmentAcceptance";
import * as llm from "../../api/lib/llm";
import * as resources from "../../api/services/aiResources";

const db = getDb();
const sqlite = getSqliteClient();
const app = createApp();
const firstContent = "客户同意提供验收清单";
const secondContent = "客户同意补充部署计划";

type TransportState = { loseNextReviewResponse: boolean };
function api(token?: string, transport?: TransportState) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => {
      const url = String(input);
      const response = await app.fetch(new Request(url, init));
      if (transport?.loseNextReviewResponse && url.includes("candidate.reviewCommitments") && response.ok) {
        transport.loseNextReviewResponse = false;
        throw new TypeError("synthetic response lost after the HTTP handler committed");
      }
      return response;
    },
  })] });
}

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...Object.fromEntries(Object.entries(schema).filter(([name]) => name !== "evidenceLinks")),
    ...materialTables,
  });
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(`CREATE TABLE customer_visit_analysis_history (
    summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
    material_version INTEGER NOT NULL, snapshot_json TEXT NOT NULL
  )`);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql", import.meta.url), "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT commitment_acceptance_352"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(enqueueAnalysis).mockClear();
  sqlite.exec("ROLLBACK TO commitment_acceptance_352; RELEASE commitment_acceptance_352");
});
afterAll(() => sqlite.close());

async function actor(username: string, role = "user") {
  const user = db.insert(schema.users).values({
    username, role, status: "approved", passwordHash: "synthetic-not-used-for-login",
  }).returning().get();
  const token = await issueAccessToken(user.id, user.tokenVersion);
  return { user, token, client: api(token) };
}

function modelSummary(contents = [firstContent, secondContent], dueDate: string | null = null, quotePrefix = "") {
  return VisitSummarySchema.parse({
    customerSnapshot: "合成客户承诺采用验证", newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
    commitments: { byUs: [], byCustomer: contents.map(content => ({
      content, dueDate, evidence: { quote: `${quotePrefix}${content}` }, suggestedRole: "sales",
      suggestedPriority: "normal", suggestionReason: "合成原文", existingItemId: null,
    })) },
  });
}

async function analyze(owner: Awaited<ReturnType<typeof actor>>, material: VisitMaterialReference) {
  const task = await owner.client.visitAnalysis.organizeMaterialBatch.mutate({ ...material, requestId: randomUUID() });
  const claim = await claimAnalysisTask(task.taskId);
  expect(claim).not.toBeNull();
  await runVisitAnalysis(task.taskId, { version: claim!.version });
  const batch = await owner.client.visitAnalysis.getMaterialBatch.query(material);
  expect(batch.status).toBe("done");
  const ref = { ...material, taskId: task.taskId, summaryId: batch.resultId! };
  const result = await owner.client.visitAnalysis.materialResult.query(ref);
  return { ref, result };
}

async function completed(summary = modelSummary()) {
  const owner = await actor("acceptance-owner");
  const observer = await actor("acceptance-observer");
  const outsider = await actor("acceptance-outsider");
  const saved = await owner.client.customer.saveVisitMaterials.mutate({
    submissionId: randomUUID(), newCustomerName: "虚构承诺入档客户",
    content: `合成会议纪要。${firstContent}。\n${secondContent}。`,
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const batches = await owner.client.visitAnalysis.listMaterialBatches.query(visit);
  const material = { ...visit, batchId: batches.batches[0].batchId, version: 1 };
  db.insert(schema.groupRoleAssignments).values({
    customerGroupId: visit.customerGroupId, userId: observer.user.id, role: "observer", updatedBy: owner.user.id,
  }).run();
  vi.spyOn(resources, "withAiActor").mockImplementation((_actorId, work) => work());
  const chat = vi.spyOn(llm, "chatJson").mockResolvedValue(summary as never);
  return { owner, observer, outsider, visit, material, chat, ...await analyze(owner, material) };
}

type Fixture = Awaited<ReturnType<typeof completed>>;
type Analysis = Pick<Fixture, "ref" | "result" | "owner">;
function candidateRow(f: Analysis, index: number) {
  const original = f.result.generatedSummary.commitments.byCustomer[index];
  const rows = db.select().from(schema.extractionCandidates).where(and(
    eq(schema.extractionCandidates.sourceSummaryId, f.ref.summaryId),
    eq(schema.extractionCandidates.evidenceQuote, original.evidence.quote),
  )).all();
  expect(rows).toHaveLength(1);
  return rows[0];
}
function decision(f: Analysis, index: number, operation?: "create"): Extract<CommitmentReviewDecision, { operation: "create" }>;
function decision(f: Analysis, index: number, operation: "defer"): Extract<CommitmentReviewDecision, { operation: "defer" }> & { expectedCandidateVersion: number };
function decision(f: Analysis, index: number, operation: "create" | "defer" = "create") {
  return {
    candidateId: `commitment:customer:${index}`, candidateVersion: f.result.analysisVersion,
    expectedCandidateVersion: candidateRow(f, index).version, operation,
  };
}
async function intent(f: Analysis, decisions: CommitmentReviewDecision[] = [decision(f, 0)], summary?: VisitSummary): Promise<CommitmentReviewInput> {
  const current = await f.owner.client.visitAnalysis.materialResult.query(f.ref);
  const archive = await f.owner.client.visitAnalysis.confirmedCommitments.query(f.ref);
  return {
    ...f.ref, expectedTaskVersion: current.taskVersion, expectedReviewToken: current.reviewToken,
    analysisVersion: current.analysisVersion, archiveSnapshotVersion: archive.archiveSnapshotVersion,
    summary: summary ?? current.summary, decisions,
  };
}
function protectedRecords() {
  return {
    visits: db.select().from(schema.customers).all(),
    tasks: db.select().from(schema.analysisTasks).all(),
    summaries: db.select().from(schema.visitSummaries).all(),
    candidates: db.select().from(schema.extractionCandidates).all(),
    items: db.select().from(schema.actionItems).all(),
    events: db.select().from(schema.actionItemEvents).all(),
    audits: db.select().from(schema.auditLogs).all(),
    history: sqlite.prepare("SELECT * FROM customer_visit_analysis_history ORDER BY summary_id").all(),
  };
}
function addLegacy(f: Fixture, content: string, overrides: Partial<typeof schema.actionItems.$inferInsert> = {}) {
  return db.insert(schema.actionItems).values({
    customerGroupId: f.visit.customerGroupId, sourceVisitId: f.visit.visitId, content, owner: "customer",
    fingerprint: `synthetic:${content}`, ...overrides,
  }).returning().get();
}
async function nextAnalysis(f: Fixture, summary: VisitSummary) {
  const material = await f.owner.client.visitAnalysis.appendVisitMaterials.mutate({
    ...f.visit, submissionId: randomUUID(),
    content: summary.commitments.byCustomer.map(entry => entry.evidence.quote).join("。\n"),
  });
  f.chat.mockResolvedValueOnce(summary as never);
  return { owner: f.owner, ...await analyze(f.owner, material) };
}

async function sameTargetRound(values: { content: string; dueDate: string | null }[]) {
  const f = await completed();
  await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
  const target = db.select().from(schema.actionItems).get()!;
  const summary = modelSummary(values.map(value => value.content));
  summary.commitments.byCustomer = summary.commitments.byCustomer.map((entry, index) => ({
    ...entry, dueDate: values[index].dueDate, existingItemId: target.id,
    evidence: { quote: `同一承诺第${index + 1}条独立依据：${entry.content}` },
  }));
  const next = await nextAnalysis(f, summary);
  return { f, target, next };
}

// These requests traverse Hono, tRPC serialization, JWT and current user lookup.
// The only replaced application boundaries are the model response and queue dispatch.
describe("#352 fixed commitment acceptance over HTTP and SQLite", () => {
  it("preserves the edited legacy accept contract for a candidate with no material run or history binding", async () => {
    const owner = await actor("genuine-legacy-owner");
    const group = db.insert(schema.customerGroups).values({ name: "独立历史客户", normalizedName: "独立历史客户" }).returning().get();
    const visit = db.insert(schema.customers).values({ slug: "genuine-legacy-visit", name: group.name,
      customerGroupId: group.id, userId: owner.user.id, source: "upload", data: { customer_summary: "历史知识包" } }).returning().get();
    const savedSummary = db.insert(schema.visitSummaries).values({ customerId: visit.id,
      summaryJson: modelSummary(["历史生成的清单范围"]) as Record<string, unknown>,
      promptVersion: "synthetic-legacy-prompt", model: "synthetic-legacy-model", inputHash: "synthetic-legacy-input" }).returning().get();
    const generated: ActionItemCandidatePayload = { type: "action_item", version: 1, content: "历史生成的清单范围", owner: "customer",
      dueDate: null, suggestedRole: "sales", suggestedPriority: "normal", suggestionReason: "旧模型建议" };
    const candidate = db.insert(schema.extractionCandidates).values({ candidateType: "action_item", operation: "create",
      customerGroupId: group.id, sourceVisitId: visit.id, sourceSummaryId: savedSummary.id, payloadVersion: 1,
      payloadJson: generated as unknown as Record<string, unknown>, evidenceQuote: "旧会议中的承诺依据",
      dedupeKey: "synthetic-genuine-legacy-candidate", model: "synthetic-legacy-model", promptVersion: "synthetic-legacy-prompt" }).returning().get();
    expect(db.select().from(schema.analysisTasks).all()).toHaveLength(0);
    expect(db.select().from(materialTables.visitMaterialRuns).all()).toHaveLength(0);
    expect(protectedRecords().history).toHaveLength(0);
    const editedPayload = { ...generated, content: "人工修改后的历史清单范围", dueDate: "2027-08-20" };
    const request = { candidateId: candidate.id, expectedVersion: candidate.version, editedPayload };
    const accepted = await owner.client.candidate.accept.mutate(request);
    const item = db.select().from(schema.actionItems).where(eq(schema.actionItems.id, accepted.actionItemId)).get()!;
    expect(item).toMatchObject({ content: editedPayload.content, dueDate: editedPayload.dueDate, owner: "customer",
      customerGroupId: group.id, sourceVisitId: visit.id, sourceSummaryId: savedSummary.id,
      sourceType: "accepted_ai_candidate", sourceRefId: candidate.id, confirmedBy: owner.user.id });
    expect(db.select().from(schema.extractionCandidates).where(eq(schema.extractionCandidates.id, candidate.id)).get()).toMatchObject({
      status: "accepted", version: candidate.version + 1, acceptedEntityId: item.id, payloadJson: editedPayload,
    });
    expect(db.select().from(schema.actionItems).all()).toHaveLength(1);
    expect(db.select().from(schema.actionItemEvents).all()).toHaveLength(1);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
    const committed = protectedRecords();
    const archive = await owner.client.actionItem.confirmedArchive.query({ groupId: group.id });
    expect(archive.items).toMatchObject([{ id: item.id, content: editedPayload.content, dueDate: editedPayload.dueDate,
      sources: [{ candidateId: candidate.id, status: "unavailable", reason: "fixed_result_missing" }] }]);
    expect(await owner.client.actionItem.commitmentSource.query({ groupId: group.id, itemId: item.id, candidateId: candidate.id }))
      .toEqual({ candidateId: candidate.id, status: "unavailable", reason: "fixed_result_missing" });
    await expect(owner.client.candidate.accept.mutate(request)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(committed);
    expect(enqueueAnalysis).not.toHaveBeenCalled();
  });

  it("commits one edited commitment and one deferral, then preserves both decisions across sessions", async () => {
    const f = await completed();
    const summary = structuredClone(f.result.summary);
    summary.commitments.byCustomer[0].content = "人工核对后提供最终验收清单";
    summary.commitments.byCustomer[0].dueDate = "2027-01-20";
    const originalHistory = protectedRecords().history;
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")], summary);
    await f.owner.client.candidate.reviewCommitments.mutate(input);
    const [item] = db.select().from(schema.actionItems).all();
    expect(db.select().from(schema.actionItems).all()).toHaveLength(1);
    expect(item).toMatchObject({
      content: summary.commitments.byCustomer[0].content, dueDate: "2027-01-20", owner: "customer",
      sourceVisitId: f.ref.visitId, sourceSummaryId: f.ref.summaryId, sourceType: "accepted_ai_candidate",
      confirmedBy: f.owner.user.id,
    });
    expect(candidateRow(f, 0)).toMatchObject({ status: "accepted", acceptedEntityId: item.id, reviewedBy: f.owner.user.id, version: 1 });
    expect(candidateRow(f, 1)).toMatchObject({ status: "pending", reviewReason: "deferred", reviewedBy: f.owner.user.id, version: 1 });
    const otherSession = api(f.owner.token);
    const archive = await otherSession.visitAnalysis.confirmedCommitments.query(f.ref);
    expect(archive.items.filter(entry => entry.confirmation === "accepted").map(entry => entry.id)).toEqual([item.id]);
    expect((await otherSession.visitAnalysis.materialResult.query(f.ref)).summary).toEqual(summary);
    expect(protectedRecords().history).toEqual(originalHistory);
    expect(db.select().from(schema.customers).all()).toHaveLength(1);
    const deferredAudit = db.select().from(schema.auditLogs).all().find(row => row.entityId === candidateRow(f, 1).id && row.action.includes("defer"));
    expect(deferredAudit).toMatchObject({ actorUserId: f.owner.user.id });
    await otherSession.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 1)]));
    expect(candidateRow(f, 1)).toMatchObject({ status: "accepted", version: 2 });
    expect(db.select().from(schema.actionItems).all()).toHaveLength(2);
    expect(db.select().from(schema.auditLogs).all()).toContainEqual(deferredAudit);
  });

  it("replays an identical request after a lost response without repeating rows, events or audit", async () => {
    const f = await completed();
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")]);
    const transport = { loseNextReviewResponse: true };
    const flaky = api(f.owner.token, transport);
    await expect(flaky.candidate.reviewCommitments.mutate(input)).rejects.toThrow();
    expect(transport.loseNextReviewResponse).toBe(false);
    expect(candidateRow(f, 0).status).toBe("accepted");
    const committed = protectedRecords();
    const firstReplay = await flaky.candidate.reviewCommitments.mutate(input);
    expect(await api(f.owner.token).candidate.reviewCommitments.mutate(input)).toEqual(firstReplay);
    expect(protectedRecords()).toEqual(committed);
  });

  it("rolls adoption and its receipt back when the caller's final transaction write fails", async () => {
    const f = await completed();
    const summary = structuredClone(f.result.summary);
    summary.commitments.byCustomer[0].content = "联合操作的最终确认值必须整笔回滚";
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")], summary);
    const before = protectedRecords();
    sqlite.exec(`CREATE TRIGGER outer_adoption_receipt_failure BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'synthetic.outer_adoption_receipt'
      BEGIN SELECT RAISE(ABORT, 'synthetic outer transaction write failure'); END`);
    expect(() => db.transaction(tx => {
      const receipt = reviewCommitmentsIn(tx, f.owner.user, input);
      expect(receipt.decisions).toMatchObject([{ operation: "create", actionItemId: expect.any(Number) }, { operation: "defer" }]);
      expect(tx.select().from(schema.actionItems).all()).toHaveLength(1);
      tx.insert(schema.auditLogs).values({ actorUserId: f.owner.user.id, entityType: "visit_summary",
        entityId: input.summaryId, action: "synthetic.outer_adoption_receipt", source: "human" }).run();
    }, { behavior: "immediate" })).toThrow("synthetic outer transaction write failure");
    expect(protectedRecords()).toEqual(before);
    sqlite.exec("DROP TRIGGER outer_adoption_receipt_failure");
    await f.owner.client.candidate.reviewCommitments.mutate(input);
    expect(candidateRow(f, 0).status).toBe("accepted");
    expect(db.select().from(schema.actionItems).get()?.content).toBe(summary.commitments.byCustomer[0].content);
  });

  it("replays an outer transaction's committed adoption through both existing HTTP entry points", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")]);
    const receipt = db.transaction(tx => reviewCommitmentsIn(tx, f.owner.user, input), { behavior: "immediate" });
    const committed = protectedRecords();
    expect(await api(f.owner.token).candidate.reviewCommitments.mutate(input)).toEqual(receipt);
    expect(await api(f.owner.token).candidate.accept.mutate({
      candidateId: candidate.id, expectedVersion: candidate.version, fixedReview: input,
    })).toEqual({ success: true, actionItemId: receipt.decisions[0].actionItemId });
    expect(protectedRecords()).toEqual(committed);
  });

  it("identifies an existing HTTP adoption inside the caller's transaction without repeating writes", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    const input = await intent(f);
    const accepted = await f.owner.client.candidate.accept.mutate({
      candidateId: candidate.id, expectedVersion: candidate.version, fixedReview: input,
    });
    const committed = protectedRecords();
    const projection = db.transaction(tx => {
      const current = readMaterialCandidatesIn(tx, f.owner.user, f.ref);
      expect(reviewCommitmentsIn(tx, f.owner.user, input).decisions[0].actionItemId).toBe(accepted.actionItemId);
      return current;
    }, { behavior: "immediate" });
    expect(projection.items.find(item => item.candidateId === input.decisions[0].candidateId)).toMatchObject({
      extractionCandidateId: candidate.id, status: "accepted", acceptedEntityId: accepted.actionItemId,
      version: candidate.version + 1, reason: null,
    });
    expect(protectedRecords()).toEqual(committed);
  });

  it.each(["review", "task", "analysis", "archive", "candidate"] as const)("rejects a stale %s version without partial writes", async stale => {
    const f = await completed();
    const input = await intent(f);
    if (stale === "review") input.expectedReviewToken = "0".repeat(64);
    if (stale === "task") input.expectedTaskVersion++;
    if (stale === "analysis") input.analysisVersion++;
    if (stale === "archive") input.archiveSnapshotVersion = "0".repeat(64);
    if (stale === "candidate") input.decisions[0].expectedCandidateVersion = 99;
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("allows one competing HTTP session to decide the same candidate version", async () => {
    const f = await completed();
    const first = await intent(f, [decision(f, 0)]);
    const second = { ...first, decisions: [decision(f, 0, "defer")] };
    const results = await Promise.allSettled([
      api(f.owner.token).candidate.reviewCommitments.mutate(first),
      api(f.owner.token).candidate.reviewCommitments.mutate(second),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected");
    expect(rejected).toMatchObject({ reason: { data: { code: "CONFLICT" } } });
    const row = candidateRow(f, 0);
    expect(row.version).toBe(1);
    expect(db.select().from(schema.actionItems).all()).toHaveLength(row.status === "accepted" ? 1 : 0);
  });

  it("requires current review and customer write rights, including after owner transfer", async () => {
    const f = await completed();
    db.insert(schema.customerMasterProfiles).values({
      customerGroupId: f.visit.customerGroupId, initialFollowerUserId: f.owner.user.id,
    }).onConflictDoUpdate({ target: schema.customerMasterProfiles.customerGroupId,
      set: { initialFollowerUserId: f.owner.user.id } }).run();
    const input = await intent(f);
    const before = protectedRecords();
    await expect(api().candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(f.observer.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(f.outsider.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(f.owner.client.candidate.reviewCommitments.mutate({ ...input, customerGroupId: input.customerGroupId + 100 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    expect(protectedRecords()).toEqual(before);
    const profile = db.update(schema.customerMasterProfiles).set({ initialFollowerUserId: f.observer.user.id })
      .where(eq(schema.customerMasterProfiles.customerGroupId, f.visit.customerGroupId)).returning().get();
    expect(profile?.initialFollowerUserId).toBe(f.observer.user.id);
    const transferred = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(protectedRecords()).toEqual(transferred);
  });

  it("rolls the whole round back when the final receipt audit fails", async () => {
    const f = await completed();
    const summary = structuredClone(f.result.summary);
    summary.commitments.byCustomer[0].content = "核对结果与采用必须一起回滚";
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")], summary);
    const before = protectedRecords();
    sqlite.exec(`CREATE TRIGGER acceptance_receipt_failure BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'commitments.reviewed'
      BEGIN SELECT RAISE(ABORT, 'synthetic final receipt failure'); END`);
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toThrow();
    expect(protectedRecords()).toEqual(before);
    sqlite.exec("DROP TRIGGER acceptance_receipt_failure");
    await f.owner.client.candidate.reviewCommitments.mutate(input);
    expect(candidateRow(f, 0).status).toBe("accepted");
  });

  it.each(["evidence", "remove", "reorder", "target"] as const)("rejects changed generated %s identity", async change => {
    const f = await completed();
    const summary = structuredClone(f.result.summary);
    if (change === "evidence") summary.commitments.byCustomer[0].evidence.quote = secondContent;
    if (change === "remove") summary.commitments.byCustomer.pop();
    if (change === "reorder") summary.commitments.byCustomer.reverse();
    if (change === "target") summary.commitments.byCustomer[0].existingItemId = 9999;
    const input = await intent(f, [decision(f, 0)], summary);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("keeps unrelated unverified and system records from blocking an independent new commitment", async () => {
    const f = await completed();
    const old = addLegacy(f, "等待证明已确认的历史承诺", { confirmedBy: f.owner.user.id, confirmedAt: new Date(), statusSource: "human" });
    const system = addLegacy(f, "里程碑提醒：设备联调", { sourceType: "milestone", sourceRefId: 17, fingerprint: "milestone:17", statusSource: "system" });
    const beforeEvents = db.select().from(schema.actionItemEvents).all();
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, old.id)).get()).toEqual(old);
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, system.id)).get()).toEqual(system);
    expect(db.select().from(schema.actionItemEvents).all().filter(event => event.actionItemId === old.id || event.actionItemId === system.id)).toEqual(beforeEvents);
    expect(db.select().from(schema.actionItems).all()).toHaveLength(3);
  });

  it("refuses a stored fingerprint collision with unverified history and preserves all records", async () => {
    const f = await completed();
    addLegacy(f, "旧显示文本", { fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: firstContent }) });
    const input = await intent(f);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toThrow();
    expect(protectedRecords()).toEqual(before);
  });

  it("persists an unmapped deferral while adopting a separate mapped commitment", async () => {
    const summary = modelSummary();
    summary.commitments.byCustomer[1].evidence.quote = "原文没有记录这一段依据";
    const f = await completed(summary);
    const unmapped: CommitmentReviewDecision = {
      candidateId: "commitment:customer:1", candidateVersion: f.result.analysisVersion, operation: "defer",
    };
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 0), unmapped]));
    const projection = await f.owner.client.candidate.materialCandidates.query(f.ref);
    expect(projection.items.find(item => item.candidateId === unmapped.candidateId)).toMatchObject({
      extractionCandidateId: null, status: "unmapped", decision: "defer",
    });
    expect(db.select().from(schema.actionItems).all()).toHaveLength(1);
    expect(db.select().from(schema.auditLogs).all()).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "commitment.deferred_unmapped", actorUserId: f.owner.user.id }),
    ]));
  });

  it("rejects two generated slots that share one stored candidate instead of applying contradictory decisions", async () => {
    const f = await completed(modelSummary([firstContent, firstContent]));
    expect(candidateRow(f, 0).id).toBe(candidateRow(f, 1).id);
    const input = await intent(f, [decision(f, 0), decision(f, 1, "defer")]);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input)).rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("recovers an adopted edited candidate and fixed source from a legacy snapshot without stored bindings", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    const summary = structuredClone(f.result.summary);
    summary.commitments.byCustomer[0].content = "旧分析最终确认的清单范围";
    summary.commitments.byCustomer[0].dueDate = "2027-04-16";
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 0)], summary));
    sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=json_remove(snapshot_json, '$.candidateBindings') WHERE summary_id=?")
      .run(f.ref.summaryId);
    const projection = await api(f.owner.token).candidate.materialCandidates.query(f.ref);
    expect(projection.items.find(item => item.candidateId === "commitment:customer:0")).toMatchObject({
      extractionCandidateId: candidate.id, status: "accepted", version: candidate.version + 1, hasFixedBinding: false,
    });
    const item = db.select().from(schema.actionItems).get()!;
    const archive = await f.owner.client.actionItem.confirmedArchive.query({ groupId: f.visit.customerGroupId });
    expect(archive.items.find(entry => entry.id === item.id)?.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ candidateId: candidate.id, status: "available" }),
    ]));
    const source = await f.owner.client.actionItem.commitmentSource.query({
      groupId: f.visit.customerGroupId, itemId: item.id, candidateId: candidate.id,
    });
    expect(source).toMatchObject({ status: "available", ref: f.ref, citation: { quote: firstContent } });
    expect(item).toMatchObject({ content: summary.commitments.byCustomer[0].content, dueDate: "2027-04-16" });
  });

  it("reads a legacy unbound deferral across HTTP sessions without changing its compatible candidate row", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    const candidatesBefore = db.select().from(schema.extractionCandidates).all();
    const fixed = await f.owner.client.candidate.materialCandidates.query(f.ref);
    expect(fixed.items.find(item => item.candidateId === "commitment:customer:0"))
      .toMatchObject({ extractionCandidateId: candidate.id, version: candidate.version, hasFixedBinding: true });
    sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=json_remove(snapshot_json, '$.candidateBindings') WHERE summary_id=?")
      .run(f.ref.summaryId);
    const compatible = await f.owner.client.candidate.materialCandidates.query(f.ref);
    expect(compatible.items.find(item => item.candidateId === "commitment:customer:0")).toMatchObject({
      extractionCandidateId: candidate.id, version: candidate.version, status: "pending", hasFixedBinding: false,
    });
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(f)))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
    const deferred = decision(f, 0, "defer");
    const receipt = await f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [deferred]));
    expect(receipt.decisions).toEqual([{ candidateId: deferred.candidateId, operation: "defer",
      extractionCandidateId: null, version: null, actionItemId: null }]);
    const projection = await api(f.owner.token).candidate.materialCandidates.query(f.ref);
    expect(projection.items.find(item => item.candidateId === deferred.candidateId)).toMatchObject({
      extractionCandidateId: candidate.id, version: candidate.version, status: "pending", decision: "defer", acceptedEntityId: null,
      hasFixedBinding: false,
    });
    expect(db.select().from(schema.extractionCandidates).all()).toEqual(candidatesBefore);
    expect(db.select().from(schema.actionItems).all()).toHaveLength(0);
    expect(db.select().from(schema.actionItemEvents).all()).toHaveLength(0);
    expect(db.select().from(schema.auditLogs).all()).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "commitment.deferred_unmapped", entityId: f.ref.summaryId,
        afterJson: expect.objectContaining({ candidateId: deferred.candidateId, decision: "defer" }) }),
    ]));
  });

  it.each(["absent", "missing_key", "ambiguous", "invalid"] as const)("refuses a new adoption with %s fixed bindings instead of guessing by text or position", async change => {
    const f = await completed();
    const first = candidateRow(f, 0);
    const second = candidateRow(f, 1);
    if (change === "absent") {
      sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=json_remove(snapshot_json, '$.candidateBindings') WHERE summary_id=?")
        .run(f.ref.summaryId);
    } else {
      const bindings = change === "missing_key" ? { "commitment:customer:1": second.id }
        : change === "ambiguous" ? { "commitment:customer:0": first.id, "commitment:customer:1": first.id }
        : { "commitment:customer:0": second.id, "commitment:customer:1": first.id };
      sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=json_set(snapshot_json, '$.candidateBindings', json(?)) WHERE summary_id=?")
        .run(JSON.stringify(bindings), f.ref.summaryId);
    }
    const input = await intent(f);
    const before = protectedRecords();
    const projection = db.transaction(tx => readMaterialCandidatesIn(tx, f.owner.user, f.ref), { behavior: "immediate" });
    const reason = change === "ambiguous" ? "candidate_binding_ambiguous"
      : change === "invalid" ? "candidate_binding_invalid" : "candidate_binding_missing";
    expect(projection.items.find(item => item.candidateId === "commitment:customer:0")).toMatchObject({
      extractionCandidateId: null, version: null, status: "unmapped", acceptedEntityId: null, reason, hasFixedBinding: false,
    });
    await expect(f.owner.client.candidate.reviewCommitments.mutate(input))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("keeps a missing versioned snapshot from falling back to the legacy acceptance path", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    sqlite.prepare("DELETE FROM customer_visit_analysis_history WHERE summary_id=?").run(f.ref.summaryId);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.accept.mutate({ candidateId: candidate.id, expectedVersion: candidate.version }))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("forwards and replays the full fixed contract through accept while rejecting a mismatched outer candidate version atomically", async () => {
    const f = await completed();
    const candidate = candidateRow(f, 0);
    const fixedReview = await intent(f, [decision(f, 0), decision(f, 1, "defer")]);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.accept.mutate({
      candidateId: candidate.id, expectedVersion: candidate.version + 1, fixedReview,
    })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(protectedRecords()).toEqual(before);
    const request = { candidateId: candidate.id, expectedVersion: candidate.version, fixedReview };
    const accepted = await f.owner.client.candidate.accept.mutate(request);
    expect(accepted).toMatchObject({ success: true, actionItemId: candidateRow(f, 0).acceptedEntityId });
    const committed = protectedRecords();
    expect(await api(f.owner.token).candidate.accept.mutate(request)).toEqual(accepted);
    expect(protectedRecords()).toEqual(committed);
  });

  it("maintains content fingerprints only for changed commitment content and preserves milestone source identity", async () => {
    const f = await completed();
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    const target = db.select().from(schema.actionItems).get()!;
    await f.owner.client.actionItem.update.mutate({
      itemId: target.id, expectedVersion: target.version, content: target.content, dueDate: "2027-03-01", priority: "high", notes: "仅改详情",
    });
    const details = db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()!;
    expect(details.fingerprint).toBe(target.fingerprint);
    const content = "人工修改了承诺的清单范围";
    await f.owner.client.actionItem.update.mutate({ itemId: target.id, expectedVersion: details.version, content });
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()?.fingerprint)
      .toBe(makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content }));
    const milestone = addLegacy(f, "里程碑提醒：初始标题", { sourceType: "milestone", sourceRefId: 18, fingerprint: "milestone:18", statusSource: "system" });
    await f.owner.client.actionItem.update.mutate({ itemId: milestone.id, expectedVersion: milestone.version, content: "里程碑提醒：已修改标题" });
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, milestone.id)).get()).toMatchObject({
      sourceType: "milestone", sourceRefId: 18, fingerprint: "milestone:18",
    });
    const duplicate = addLegacy(f, "另一已存在内容", {
      fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: "另一已存在内容" }),
    });
    const current = db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()!;
    const before = protectedRecords();
    await expect(f.owner.client.actionItem.update.mutate({ itemId: target.id, expectedVersion: current.version, content: duplicate.content }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(before);
  });

  it("applies same-target date decisions in candidate order and records both accepted changes", async () => {
    const { f, target, next } = await sameTargetRound([
      { content: firstContent, dueDate: "2027-06-01" },
      { content: firstContent, dueDate: "2027-06-02" },
    ]);
    const updates: Extract<CommitmentReviewDecision, { operation: "update" }>[] = [0, 1].map(index => ({
      ...decision(next, index), operation: "update", targetId: target.id, targetVersion: target.version,
      fields: { dueDate: next.result.summary.commitments.byCustomer[index].dueDate },
    }));
    const staleTarget = [updates[0], { ...updates[1], targetVersion: target.version + 100 }];
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(next, staleTarget)))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, updates));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: "2027-06-02", version: target.version + 2,
    });
    for (const index of [0, 1]) expect(candidateRow(next, index)).toMatchObject({ status: "accepted", acceptedEntityId: target.id, version: 1 });
    const details = db.select().from(schema.actionItemEvents).orderBy(schema.actionItemEvents.id).all().filter(event => event.eventType === "details_changed");
    expect(details).toHaveLength(2);
    expect(details[0]).toMatchObject({ oldValueJson: { dueDate: null }, newValueJson: { dueDate: "2027-06-01" } });
    expect(details[1]).toMatchObject({ oldValueJson: { dueDate: "2027-06-01" }, newValueJson: { dueDate: "2027-06-02" } });
    const acceptedIds = [candidateRow(next, 0).id, candidateRow(next, 1).id];
    const audits = db.select().from(schema.auditLogs).orderBy(schema.auditLogs.id).all().filter(row => row.action === "candidate.accepted" && acceptedIds.includes(row.entityId));
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ entityId: acceptedIds[0], beforeJson: { value: { dueDate: null } },
      afterJson: { operation: "update", value: { dueDate: "2027-06-01" } } });
    expect(audits[1]).toMatchObject({ entityId: acceptedIds[1], beforeJson: { value: { dueDate: "2027-06-01" } },
      afterJson: { operation: "update", value: { dueDate: "2027-06-02" } } });
  });

  it("applies complementary content and date updates to the same original target version", async () => {
    const content = "客户提供最终确认的验收清单范围";
    const { f, target, next } = await sameTargetRound([
      { content, dueDate: null }, { content: firstContent, dueDate: "2027-06-10" },
    ]);
    const updates: CommitmentReviewDecision[] = [
      { ...decision(next, 0), operation: "update", targetId: target.id, targetVersion: target.version, fields: { content } },
      { ...decision(next, 1), operation: "update", targetId: target.id, targetVersion: target.version, fields: { dueDate: "2027-06-10" } },
    ];
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, updates));
    expect(db.select().from(schema.actionItems).all()).toHaveLength(1);
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content, dueDate: "2027-06-10", version: target.version + 2, sourceSummaryId: target.sourceSummaryId,
      fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content }),
    });
    expect(candidateRow(next, 0)).toMatchObject({ status: "accepted", acceptedEntityId: target.id,
      payloadJson: { content, dueDate: null } });
    expect(candidateRow(next, 1)).toMatchObject({ status: "accepted", acceptedEntityId: target.id,
      payloadJson: { content: firstContent, dueDate: "2027-06-10" } });
    const details = db.select().from(schema.actionItemEvents).orderBy(schema.actionItemEvents.id).all().filter(event => event.eventType === "details_changed");
    expect(details).toHaveLength(2);
    expect(details[0]).toMatchObject({ oldValueJson: { content: firstContent, dueDate: null }, newValueJson: { content, dueDate: null } });
    expect(details[1]).toMatchObject({ oldValueJson: { content, dueDate: null }, newValueJson: { content, dueDate: "2027-06-10" } });
  });

  it("accepts repeated equal date updates for the same target", async () => {
    const { f, target, next } = await sameTargetRound([
      { content: firstContent, dueDate: "2027-06-15" }, { content: firstContent, dueDate: "2027-06-15" },
    ]);
    const updates: CommitmentReviewDecision[] = [0, 1].map(index => ({
      ...decision(next, index), operation: "update", targetId: target.id, targetVersion: target.version,
      fields: { dueDate: "2027-06-15" },
    }));
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, updates));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: "2027-06-15", version: target.version + 2,
    });
    for (const index of [0, 1]) expect(candidateRow(next, index)).toMatchObject({ status: "accepted", acceptedEntityId: target.id, version: 1 });
  });

  it("attaches two independently fixed sources to one target without changing its formal content or date", async () => {
    const { f, target, next } = await sameTargetRound([
      { content: firstContent, dueDate: "2027-06-20" }, { content: firstContent, dueDate: "2027-06-21" },
    ]);
    const second = candidateRow(next, 1);
    const projection = await f.owner.client.candidate.materialCandidates.query(next.ref);
    expect(projection.items).toHaveLength(2);
    for (const item of projection.items) expect(item).toMatchObject({ operation: "attach_evidence", targetEntityId: target.id });
    const attachments: CommitmentReviewDecision[] = [0, 1].map(index => ({
      ...decision(next, index), operation: "attach_evidence", targetId: target.id, targetVersion: target.version,
    }));
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, attachments));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: target.dueDate, version: target.version + 2,
      sourceVisitId: target.sourceVisitId, sourceSummaryId: target.sourceSummaryId,
      evidenceQuote: second.evidenceQuote, proposalSummaryId: next.ref.summaryId,
    });
    const archive = await f.owner.client.actionItem.confirmedArchive.query({ groupId: f.visit.customerGroupId });
    const sources = archive.items.find(item => item.id === target.id)!.sources;
    expect(sources).toHaveLength(3);
    for (const index of [0, 1]) {
      const candidate = candidateRow(next, index);
      expect(candidate).toMatchObject({ status: "accepted", acceptedEntityId: target.id, version: 1 });
      const source = await f.owner.client.actionItem.commitmentSource.query({ groupId: f.visit.customerGroupId, itemId: target.id, candidateId: candidate.id });
      expect(source).toMatchObject({ status: "available", ref: next.ref, citation: { quote: candidate.evidenceQuote } });
    }
    expect(db.select().from(schema.actionItemEvents).all().filter(event => event.eventType === "candidate_evidence_attached")).toHaveLength(2);
  });

  it("preserves a create binding when final edits match an existing commitment and permits deferral instead of attaching it", async () => {
    const f = await completed();
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    const target = db.select().from(schema.actionItems).get()!;
    const next = await nextAnalysis(f, modelSummary(["客户确认另一项独立承诺"], "2027-07-20"));
    const candidate = candidateRow(next, 0);
    const edited = structuredClone(next.result.summary);
    edited.commitments.byCustomer[0].content = target.content;
    edited.commitments.byCustomer[0].dueDate = target.dueDate;
    const projection = await f.owner.client.candidate.materialCandidates.query(next.ref);
    expect(projection.items).toMatchObject([{
      candidateId: "commitment:customer:0", extractionCandidateId: candidate.id,
      operation: "create", targetEntityId: null, status: "pending", version: candidate.version,
    }]);
    const snapshot = await f.owner.client.visitAnalysis.confirmedCommitments.query(next.ref);
    expect(snapshot.items.find(item => item.id === target.id)?.evidenceSource?.sourceSummaryId).toBe(f.ref.summaryId);
    const attach: Extract<CommitmentReviewDecision, { operation: "attach_evidence" }> = {
      ...decision(next, 0), operation: "attach_evidence", targetId: target.id, targetVersion: target.version,
    };
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [attach], edited)))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [decision(next, 0, "defer")], edited));
    expect(candidateRow(next, 0)).toMatchObject({ operation: "create", targetEntityId: null,
      status: "pending", reviewReason: "deferred", version: candidate.version + 1 });
    expect(db.select().from(schema.actionItems).all()).toEqual(before.items);
    expect(db.select().from(schema.actionItemEvents).all()).toEqual(before.events);
  });

  it("keeps a fingerprint-bound evidence candidate out of creation after its final content is edited to a new commitment", async () => {
    const f = await completed();
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    const target = db.select().from(schema.actionItems).get()!;
    const next = await nextAnalysis(f, modelSummary([firstContent]));
    const candidate = candidateRow(next, 0);
    expect(next.result.generatedSummary.commitments.byCustomer[0].existingItemId).toBeNull();
    expect(candidate).toMatchObject({ operation: "attach_evidence", targetEntityId: target.id });
    const projection = await f.owner.client.candidate.materialCandidates.query(next.ref);
    expect(projection.items).toMatchObject([{
      extractionCandidateId: candidate.id, operation: "attach_evidence", targetEntityId: target.id, hasFixedBinding: true,
    }]);
    const edited = structuredClone(next.result.summary);
    edited.commitments.byCustomer[0].content = "客户另行确认一个全新验收安排";
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [decision(next, 0)], edited)))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [decision(next, 0, "defer")], edited));
    expect(candidateRow(next, 0)).toMatchObject({ operation: "attach_evidence", targetEntityId: target.id,
      status: "pending", reviewReason: "deferred", version: candidate.version + 1 });
    expect(db.select().from(schema.actionItems).all()).toEqual(before.items);
    expect(db.select().from(schema.actionItemEvents).all()).toEqual(before.events);
  });

  it("does not establish an update target from Unicode display equivalence without the authoritative content match", async () => {
    const f = await completed();
    const first = structuredClone(f.result.summary);
    first.commitments.byCustomer[0].content = "Café 交付";
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 0)], first));
    const target = db.select().from(schema.actionItems).get()!;
    const next = await nextAnalysis(f, modelSummary(["Cafe\u0301 交付"], "2027-08-15"));
    const candidate = candidateRow(next, 0);
    expect(next.result.generatedSummary.commitments.byCustomer[0].existingItemId).toBeNull();
    expect(candidate).toMatchObject({ operation: "create", targetEntityId: null });
    const update: CommitmentReviewDecision = { ...decision(next, 0), operation: "update",
      targetId: target.id, targetVersion: target.version, fields: { dueDate: "2027-08-15" } };
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [update])))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [decision(next, 0, "defer")]));
    expect(db.select().from(schema.actionItems).all()).toEqual(before.items);
    expect(db.select().from(schema.actionItemEvents).all()).toEqual(before.events);
  });

  it("validates the original final date rather than trimming it into an adoptable value", async () => {
    const f = await completed();
    const edited = structuredClone(f.result.summary);
    edited.commitments.byCustomer[0].dueDate = " 2027-08-20 ";
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 0)], edited)))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f, [decision(f, 0, "defer")], edited));
    expect(db.select().from(schema.actionItems).all()).toEqual(before.items);
    expect(db.select().from(schema.actionItemEvents).all()).toEqual(before.events);
  });

  it("defers a date update to an explicit accepted target while related same-content history remains unverified", async () => {
    const { f, target, next } = await sameTargetRound([{ content: firstContent, dueDate: "2027-09-10" }]);
    const legacy = addLegacy(f, firstContent, { owner: "us", sourceType: "visit_commitment" });
    const snapshot = await f.owner.client.visitAnalysis.confirmedCommitments.query(next.ref);
    expect(next.result.generatedSummary.commitments.byCustomer[0].existingItemId).toBe(target.id);
    expect(snapshot.items.find(item => item.id === target.id)).toMatchObject({ confirmation: "accepted", canUpdate: true });
    expect(snapshot.items.find(item => item.id === legacy.id)).toMatchObject({ confirmation: "unverified" });
    expect(snapshot.relatedHistory.find(item => item.candidateId === "commitment:customer:0")?.itemIds).toContain(legacy.id);
    const update: CommitmentReviewDecision = { ...decision(next, 0), operation: "update",
      targetId: target.id, targetVersion: target.version, fields: { dueDate: "2027-09-10" } };
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [update])))
      .rejects.toMatchObject({ data: { code: "PRECONDITION_FAILED" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [decision(next, 0, "defer")]));
    expect(candidateRow(next, 0)).toMatchObject({ status: "pending", reviewReason: "deferred", targetEntityId: target.id });
    expect(db.select().from(schema.actionItems).all()).toEqual(before.items);
    expect(db.select().from(schema.actionItemEvents).all()).toEqual(before.events);
  });

  it("still attaches evidence to an explicit accepted target without adopting related unverified history", async () => {
    const { f, target, next } = await sameTargetRound([{ content: firstContent, dueDate: null }]);
    const legacy = addLegacy(f, firstContent, { owner: "us", sourceType: "visit_commitment" });
    const snapshot = await f.owner.client.visitAnalysis.confirmedCommitments.query(next.ref);
    expect(snapshot.relatedHistory.find(item => item.candidateId === "commitment:customer:0")?.itemIds).toContain(legacy.id);
    const attachment: CommitmentReviewDecision = { ...decision(next, 0), operation: "attach_evidence",
      targetId: target.id, targetVersion: target.version };
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [attachment]));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: target.dueDate, version: target.version + 1,
    });
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, legacy.id)).get()).toEqual(legacy);
    expect(candidateRow(next, 0)).toMatchObject({ status: "accepted", acceptedEntityId: target.id });
    expect(db.select().from(schema.actionItemEvents).all().filter(event => event.eventType === "candidate_evidence_attached")).toHaveLength(1);
  });

  it("allows independent creation beside a same-owner same-content milestone with its source fingerprint", async () => {
    const f = await completed();
    const milestone = addLegacy(f, firstContent, { owner: "customer", sourceType: "milestone", sourceRefId: 23,
      fingerprint: "milestone:23", statusSource: "system" });
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    expect(db.select().from(schema.actionItems).all()).toHaveLength(2);
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, milestone.id)).get()).toEqual(milestone);
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.sourceType, "accepted_ai_candidate")).get()).toMatchObject({
      content: firstContent, owner: milestone.owner,
      fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: firstContent }),
    });
    expect(db.select().from(schema.actionItemEvents).all().every(event => event.actionItemId !== milestone.id)).toBe(true);
  });

  it("rejects an update matching actual legacy content even when that row still stores an older content fingerprint", async () => {
    const f = await completed();
    const oldContent = "历史原指纹对应的P内容";
    const actualContent = "当前实际存在的Q内容";
    const staleFingerprint = makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: oldContent });
    const legacy = addLegacy(f, actualContent, { fingerprint: staleFingerprint, sourceType: "visit_commitment" });
    const editable = addLegacy(f, "另一条正常B承诺", {
      sourceType: "visit_commitment", fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: "另一条正常B承诺" }),
    });
    const before = protectedRecords();
    await expect(f.owner.client.actionItem.update.mutate({ itemId: editable.id, expectedVersion: editable.version, content: actualContent }))
      .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(before);
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, legacy.id)).get()).toMatchObject({
      content: actualContent, fingerprint: staleFingerprint, version: legacy.version,
    });
  });

  it("allows a current customer maintainer to attach evidence while task management still gates content updates", async () => {
    const { f, target, next } = await sameTargetRound([{ content: firstContent, dueDate: "2027-07-30" }]);
    db.update(schema.actionItems).set({ assigneeUserId: f.owner.user.id, assignedBy: f.owner.user.id })
      .where(eq(schema.actionItems.id, target.id)).run();
    db.update(schema.customerMasterProfiles).set({ initialFollowerUserId: f.outsider.user.id })
      .where(eq(schema.customerMasterProfiles.customerGroupId, f.visit.customerGroupId)).run();
    db.insert(schema.groupRoleAssignments).values({ customerGroupId: f.visit.customerGroupId, userId: f.outsider.user.id,
      role: "project_manager", updatedBy: f.owner.user.id }).run();
    const manager = { ...next, owner: f.outsider };
    expect((await manager.owner.client.visitAnalysis.materialResult.query(manager.ref)).canReview).toBe(true);
    const snapshot = await manager.owner.client.visitAnalysis.confirmedCommitments.query(manager.ref);
    expect(snapshot).toMatchObject({ canReview: true, canWrite: true });
    expect(snapshot.items.find(item => item.id === target.id)?.canUpdate).toBe(false);
    const update: CommitmentReviewDecision = { ...decision(manager, 0), operation: "update", targetId: target.id,
      targetVersion: target.version, fields: { dueDate: "2027-07-30" } };
    const before = protectedRecords();
    await expect(manager.owner.client.actionItem.update.mutate({ itemId: target.id, expectedVersion: target.version, dueDate: "2027-07-30" }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(manager.owner.client.candidate.reviewCommitments.mutate(await intent(manager, [update])))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(protectedRecords()).toEqual(before);
    const attachment: CommitmentReviewDecision = { ...decision(manager, 0), operation: "attach_evidence",
      targetId: target.id, targetVersion: target.version };
    await manager.owner.client.candidate.reviewCommitments.mutate(await intent(manager, [attachment]));
    expect(candidateRow(manager, 0)).toMatchObject({ status: "accepted", acceptedEntityId: target.id, reviewedBy: f.outsider.user.id });
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: target.dueDate, version: target.version + 1,
      sourceVisitId: target.sourceVisitId, sourceSummaryId: target.sourceSummaryId,
    });
  });

  it("checks the target version and writes only the selected final date through the shared update core", async () => {
    const f = await completed();
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(f));
    const target = db.select().from(schema.actionItems).get()!;
    const next = await nextAnalysis(f, modelSummary([firstContent], "2027-02-20", "再次确认："));
    const update: Extract<CommitmentReviewDecision, { operation: "update" }> = {
      ...decision(next, 0), operation: "update", targetId: target.id, targetVersion: target.version,
      fields: { dueDate: "2027-02-20" },
    };
    await f.owner.client.actionItem.update.mutate({ itemId: target.id, expectedVersion: target.version, notes: "另一会话的备注" });
    const stale = await intent(next, [update]);
    const before = protectedRecords();
    await expect(f.owner.client.candidate.reviewCommitments.mutate(stale)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(protectedRecords()).toEqual(before);
    await f.owner.client.candidate.reviewCommitments.mutate(await intent(next, [{ ...update, targetVersion: target.version + 1 }]));
    expect(db.select().from(schema.actionItems).where(eq(schema.actionItems.id, target.id)).get()).toMatchObject({
      content: target.content, dueDate: "2027-02-20", notes: "另一会话的备注", sourceSummaryId: f.ref.summaryId, version: target.version + 2,
    });
    const event = db.select().from(schema.actionItemEvents).all().filter(row => row.eventType === "details_changed").at(-1);
    expect(event).toMatchObject({ createdBy: f.owner.user.id, oldValueJson: { dueDate: null }, newValueJson: { dueDate: "2027-02-20" } });
  });
});
