import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import * as materialTables from "@db/repositories/customer/visitMaterialSchema";
import { VisitSummarySchema, type VisitSummary } from "@contracts/visitAnalysis";
import type { CommitmentReviewDecision } from "@contracts/customerConfirmedCommitments";
import type { VisitMaterialReference, VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "confirmed-commitments-224.sqlite"));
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
import { appRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { claimAnalysisTask } from "../../api/services/analysisTaskStore";
import { runVisitAnalysis } from "../../api/services/analysisService";
import { enqueueAnalysis } from "../../api/services/analysisWorker";
import { compareProfileCandidates } from "../../domain/customer/compareProfileCandidates";
import { makeActionItemFingerprint } from "../../api/services/candidateDedupe";
import * as llm from "../../api/lib/llm";
import * as resources from "../../api/services/aiResources";

const db = getDb();
const sqlite = getSqliteClient();
const requestId = "11111111-1111-4111-8111-111111111111";
const secondRequestId = "22222222-2222-4222-8222-222222222222";
const commitment = "客户同意提供验收清单";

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
beforeEach(() => sqlite.exec("SAVEPOINT confirmed_commitments_224"));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(enqueueAnalysis).mockClear();
  sqlite.exec("ROLLBACK TO confirmed_commitments_224; RELEASE confirmed_commitments_224");
});
afterAll(() => sqlite.close());

function callerFor(user: SessionUser | null) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

function actor(username: string) {
  const user = db.insert(schema.users).values({
    username, status: "approved", passwordHash: "synthetic-not-used-for-login",
  }).returning().get();
  return { user, caller: callerFor(user) };
}

function modelSummary(content = commitment, quote = content) {
  return VisitSummarySchema.parse({
    customerSnapshot: "合成承诺核对客户", newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
    commitments: { byUs: [], byCustomer: [{
      content, evidence: { quote }, dueDate: null, suggestedRole: "sales", suggestedPriority: "normal",
      suggestionReason: "合成资料", existingItemId: null,
    }] },
  });
}

async function analyze(owner: ReturnType<typeof actor>, material: VisitMaterialReference, id = requestId) {
  const task = await owner.caller.visitAnalysis.organizeMaterialBatch({ ...material, requestId: id });
  const claim = await claimAnalysisTask(task.taskId);
  expect(claim).not.toBeNull();
  await runVisitAnalysis(task.taskId, { version: claim!.version });
  const saved = await owner.caller.visitAnalysis.getMaterialBatch(material);
  expect(saved.status).toBe("done");
  const ref = { ...material, taskId: task.taskId, summaryId: saved.resultId! };
  const result = await owner.caller.visitAnalysis.materialResult(ref);
  const candidate = db.select().from(schema.extractionCandidates)
    .where(eq(schema.extractionCandidates.sourceSummaryId, ref.summaryId)).get()!;
  expect(candidate).toBeDefined();
  return { ref, result, candidate };
}

async function completed() {
  const owner = actor("commitment-owner");
  const viewer = actor("commitment-observer");
  const outsider = actor("commitment-outsider");
  const saved = await owner.caller.customer.saveVisitMaterials({
    submissionId: requestId, newCustomerName: "虚构承诺快照客户", content: `合成会议纪要。${commitment}。`,
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const batches = await owner.caller.visitAnalysis.listMaterialBatches(visit);
  const first = { ...visit, batchId: batches.batches[0].batchId, version: 1 };
  db.insert(schema.groupRoleAssignments).values({
    customerGroupId: visit.customerGroupId, userId: viewer.user.id, role: "observer", updatedBy: owner.user.id,
  }).run();
  vi.spyOn(resources, "withAiActor").mockImplementation((_actorId, work) => work());
  const chat = vi.spyOn(llm, "chatJson").mockResolvedValue(modelSummary() as never);
  return { owner, viewer, outsider, visit, first, chat, ...await analyze(owner, first) };
}

async function acceptFixed(f: {
  owner: ReturnType<typeof actor>; ref: VisitMaterialResultReference; candidate: typeof schema.extractionCandidates.$inferSelect;
}, summary?: VisitSummary) {
  const result = await f.owner.caller.visitAnalysis.materialResult(f.ref);
  const archive = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
  const projection = await f.owner.caller.candidate.materialCandidates(f.ref);
  const binding = projection.items.find(item => item.extractionCandidateId === f.candidate.id)!;
  const identity = { candidateId: binding.candidateId, candidateVersion: result.analysisVersion,
    expectedCandidateVersion: f.candidate.version };
  const decision: CommitmentReviewDecision = f.candidate.operation === "attach_evidence"
    ? { ...identity, operation: "attach_evidence", targetId: f.candidate.targetEntityId!,
      targetVersion: archive.items.find(item => item.id === f.candidate.targetEntityId)!.version }
    : { ...identity, operation: "create" };
  return f.owner.caller.candidate.accept({ candidateId: f.candidate.id, expectedVersion: f.candidate.version,
    fixedReview: { ...f.ref, analysisVersion: result.analysisVersion, expectedTaskVersion: result.taskVersion,
      expectedReviewToken: result.reviewToken, archiveSnapshotVersion: archive.archiveSnapshotVersion,
      summary: summary ?? result.summary, decisions: [decision] } });
}

async function accepted() {
  const f = await completed();
  const result = await acceptFixed(f);
  const item = db.select().from(schema.actionItems).where(eq(schema.actionItems.id, result.actionItemId)).get()!;
  return { ...f, item };
}

function legacy(
  f: Awaited<ReturnType<typeof completed>>,
  content: string,
  overrides: Partial<typeof schema.actionItems.$inferInsert> = {},
) {
  return db.insert(schema.actionItems).values({
    customerGroupId: f.visit.customerGroupId, sourceVisitId: f.visit.visitId, sourceSummaryId: f.ref.summaryId,
    content, owner: "customer", fingerprint: `synthetic:${content}`, ...overrides,
  }).returning().get();
}

function projection(f: Awaited<ReturnType<typeof completed>>, content: string) {
  return [{
    candidateId: f.result.candidates[0].id, candidateVersion: f.result.analysisVersion,
    value: { category: "commitment" as const, content, owner: "customer" as const, dueDate: null },
  }];
}

function protectedRecords() {
  return {
    visits: db.select().from(schema.customers).all(),
    groups: db.select().from(schema.customerGroups).all(),
    profiles: db.select().from(schema.customerMasterProfiles).all(),
    assignments: db.select().from(schema.groupRoleAssignments).all(),
    tasks: db.select().from(schema.analysisTasks).all(),
    summaries: db.select().from(schema.visitSummaries).all(),
    candidates: db.select().from(schema.extractionCandidates).all(),
    actions: db.select().from(schema.actionItems).all(),
    events: db.select().from(schema.actionItemEvents).all(),
    audits: db.select().from(schema.auditLogs).all(),
    materials: db.select().from(materialTables.visitMaterials).all(),
    runs: db.select().from(materialTables.visitMaterialRuns).all(),
    accessRequests: sqlite.prepare("SELECT * FROM access_requests ORDER BY id").all(),
    history: sqlite.prepare("SELECT * FROM customer_visit_analysis_history ORDER BY summary_id").all(),
  };
}

describe("#224 authorized confirmed commitment snapshots", () => {
  it("distinguishes accepted content, unverified history and system actions without writing", async () => {
    const f = await accepted();
    const old = legacy(f, "待核对的旧承诺");
    await f.owner.caller.actionItem.updateStatus({ itemId: old.id, status: "done", expectedVersion: old.version });
    const system = legacy(f, "里程碑提醒：设备联调", { sourceType: "milestone", sourceRefId: 77, statusSource: "system" });
    const unlinked = db.insert(schema.customers).values({
      slug: "unlinked-commitment-fixture", name: "虚构未归组历史客户", data: {}, userId: f.owner.user.id,
    }).returning().get();
    const before = protectedRecords();
    const snapshot = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(snapshot).toMatchObject({ ...f.ref, analysisVersion: f.result.analysisVersion, canReview: true, canWrite: true });
    expect(snapshot.items.find(item => item.id === f.item.id)).toMatchObject({
      confirmation: "accepted", sourceType: "accepted_ai_candidate", originCandidateId: f.candidate.id,
      value: { category: "commitment", content: commitment, owner: "customer", dueDate: null }, canUpdate: true,
    });
    expect(snapshot.items.find(item => item.id === old.id)).toMatchObject({ confirmation: "unverified" });
    expect(snapshot.items.find(item => item.id === system.id)).toMatchObject({ confirmation: "system" });
    expect(snapshot.items.every(item => !Object.hasOwn(item, "evidenceQuote"))).toBe(true);
    expect(await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref)).toEqual(snapshot);
    expect(protectedRecords()).toEqual(before);
    expect(db.select().from(schema.customers).where(eq(schema.customers.id, unlinked.id)).get()?.customerGroupId).toBeNull();
    expect(f.chat).toHaveBeenCalledTimes(1);
  });

  it("preserves a proven legacy owner for read-only manual comparison instead of inventing no old value", async () => {
    const f = await accepted();
    db.update(schema.actionItems).set({ owner: "legacy-team" }).where(eq(schema.actionItems.id, f.item.id)).run();
    const before = protectedRecords();
    const snapshot = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    const profile = snapshot.items.map(item => ({ ...item, confirmed: item.confirmation === "accepted" }));
    const result = compareProfileCandidates(f.ref, [{
      id: f.result.candidates[0].id, version: f.result.analysisVersion,
      customerGroupId: f.visit.customerGroupId, sourceVisitId: f.visit.visitId, sourceSummaryId: f.ref.summaryId,
      value: { category: "commitment", content: commitment, owner: "customer", dueDate: null },
    }], profile);
    expect(result.items[0]).toMatchObject({
      status: "needs_review", reason: "unclear_owner", targetKey: null,
      oldValues: [{ targetId: f.item.id, value: { content: commitment, owner: "legacy-team" } }],
    });
    expect(await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref)).toEqual(snapshot);
    expect(protectedRecords()).toEqual(before);
  });

  it("keeps current human-edited values accepted and invalidates on archive additions, edits and deletion", async () => {
    const f = await accepted();
    const initial = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    await f.owner.caller.actionItem.update({
      itemId: f.item.id, expectedVersion: f.item.version, content: "人工确认后的验收清单要求", dueDate: "2027-01-20",
    });
    const edited = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(edited.archiveSnapshotVersion).not.toBe(initial.archiveSnapshotVersion);
    expect(edited.items.find(item => item.id === f.item.id)).toMatchObject({
      confirmation: "accepted", version: f.item.version + 1,
      value: { content: "人工确认后的验收清单要求", dueDate: "2027-01-20" },
    });
    const content = "客户同意补充部署计划";
    const nextMaterial = await f.owner.caller.visitAnalysis.appendVisitMaterials({
      ...f.visit, submissionId: secondRequestId, content: `补录纪要。${content}。`,
    });
    f.chat.mockResolvedValueOnce(modelSummary(content) as never);
    const next = await analyze(f.owner, nextMaterial, secondRequestId);
    const added = await acceptFixed({ owner: f.owner, ...next });
    const withNew = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(withNew.archiveSnapshotVersion).not.toBe(edited.archiveSnapshotVersion);
    expect(withNew.items.find(item => item.id === added.actionItemId)?.confirmation).toBe("accepted");
    db.delete(schema.actionItems).where(eq(schema.actionItems.id, added.actionItemId)).run();
    const deleted = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(deleted.archiveSnapshotVersion).not.toBe(withNew.archiveSnapshotVersion);
    expect(deleted.items.some(item => item.id === added.actionItemId)).toBe(false);
    expect(deleted.archiveSnapshotVersion).toBe(edited.archiveSnapshotVersion);
  });

  it("limits unverified history to related candidates and checks the actual stored fingerprint after edits", async () => {
    const f = await completed();
    const old = legacy(f, "PoC 计划", {
      fingerprint: makeActionItemFingerprint({ groupId: f.visit.customerGroupId, owner: "customer", content: "PoC 计划" }),
    });
    // A historical writer left the original content fingerprint behind.
    db.update(schema.actionItems).set({ content: "客户将提供接口文档", version: old.version + 1 })
      .where(eq(schema.actionItems.id, old.id)).run();
    const otherOwner = legacy(f, "客户将提供接口文档", { owner: "us", fingerprint: "synthetic:other-owner" });
    legacy(f, "系统提醒", { sourceType: "milestone", sourceRefId: 88 });
    const before = protectedRecords();
    const unrelated = await f.owner.caller.visitAnalysis.confirmedCommitments({ ...f.ref, currentCandidates: projection(f, "另行确认全新的试点范围") });
    expect(unrelated.relatedHistory.find(item => item.candidateId === f.result.candidates[0].id)).toMatchObject({ itemIds: [], fingerprintCollisionIds: [] });
    const sameText = await f.owner.caller.visitAnalysis.confirmedCommitments({ ...f.ref, currentCandidates: projection(f, " 客户将提供 接口文档。 ") });
    expect(sameText.relatedHistory.find(item => item.candidateId === f.result.candidates[0].id)?.itemIds).toContain(old.id);
    expect(sameText.relatedHistory.find(item => item.candidateId === f.result.candidates[0].id)?.itemIds).toContain(otherOwner.id);
    const system = await f.owner.caller.visitAnalysis.confirmedCommitments({ ...f.ref, currentCandidates: projection(f, "系统提醒") });
    expect(system.relatedHistory.find(item => item.candidateId === f.result.candidates[0].id)).toMatchObject({ itemIds: [], fingerprintCollisionIds: [] });
    const fingerprint = await f.owner.caller.visitAnalysis.confirmedCommitments({ ...f.ref, currentCandidates: projection(f, " POC，计划。 ") });
    expect(fingerprint.relatedHistory.find(item => item.candidateId === f.result.candidates[0].id)?.fingerprintCollisionIds).toContain(old.id);
    expect(protectedRecords()).toEqual(before);
    const edited = structuredClone(f.result.summary);
    edited.commitments.byCustomer[0].content = " POC，计划。 ";
    await expect(acceptFixed(f, edited)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(protectedRecords()).toEqual(before);
  });

  it("does not infer content acceptance from an inconsistent accepted-candidate link", async () => {
    const f = await accepted();
    db.update(schema.extractionCandidates).set({ acceptedEntityId: f.item.id + 100 }).where(eq(schema.extractionCandidates.id, f.candidate.id)).run();
    const before = protectedRecords();
    const snapshot = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(snapshot.items.find(item => item.id === f.item.id)).toMatchObject({ confirmation: "unverified", originCandidateId: null });
    expect(protectedRecords()).toEqual(before);
  });

  it("keeps the original content source separate from the newest accepted evidence", async () => {
    const f = await accepted();
    const quote = "第二次讨论中再次承诺提交验收清单";
    const second = await f.owner.caller.visitAnalysis.appendVisitMaterials({ ...f.visit, submissionId: secondRequestId, content: `补录纪要。${quote}。` });
    f.chat.mockResolvedValueOnce(modelSummary(commitment, quote) as never);
    const next = await analyze(f.owner, second, secondRequestId);
    expect(next.candidate.operation).toBe("attach_evidence");
    await acceptFixed({ owner: f.owner, ...next });
    const before = protectedRecords();
    const snapshot = await f.owner.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(snapshot.items.find(item => item.id === f.item.id)).toMatchObject({
      confirmation: "accepted", sourceVisitId: f.item.sourceVisitId, sourceSummaryId: f.ref.summaryId,
      originCandidateId: f.candidate.id, latestEvidenceCandidateId: next.candidate.id,
      value: { content: commitment, owner: "customer", dueDate: null },
    });
    expect(protectedRecords()).toEqual(before);
  });

  it("requires the fixed material identity and both raw and customer-master read access", async () => {
    const f = await accepted();
    const before = protectedRecords();
    await expect(callerFor(null).visitAnalysis.confirmedCommitments(f.ref)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(f.outsider.caller.visitAnalysis.confirmedCommitments(f.ref)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await f.viewer.caller.visitAnalysis.materialResult(f.ref)).canReview).toBe(false);
    await expect(f.viewer.caller.visitAnalysis.confirmedCommitments(f.ref)).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const invalid of [
      { ...f.ref, taskId: f.ref.taskId + 100 }, { ...f.ref, summaryId: f.ref.summaryId + 100 },
      { ...f.ref, version: f.ref.version + 1 }, { ...f.ref, batchId: f.ref.batchId + 100 },
      { ...f.ref, customerGroupId: f.ref.customerGroupId + 100 }, { ...f.ref, visitId: f.ref.visitId + 100 },
    ]) {
      await expect(f.owner.caller.visitAnalysis.confirmedCommitments(invalid)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    await expect(f.owner.caller.visitAnalysis.confirmedCommitments({ ...f.ref, summaryId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const [current] = projection(f, commitment);
    await expect(f.owner.caller.visitAnalysis.confirmedCommitments({
      ...f.ref, currentCandidates: [{ ...current, candidateVersion: current.candidateVersion + 1 }],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(f.owner.caller.visitAnalysis.confirmedCommitments({
      ...f.ref, currentCandidates: [{ ...current, candidateId: "commitment:customer:missing" }],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(protectedRecords()).toEqual(before);
  });

  it("allows an approved master reader to inspect without acquiring review or mutation rights", async () => {
    const f = await accepted();
    const grant = sqlite.prepare(`INSERT INTO access_requests
      (object_type, object_id, applicant_id, reason, status, processed_by, processed_at)
      VALUES ('customer', ?, ?, '合成只读批准', 'approved', ?, unixepoch())`)
      .run(f.visit.customerGroupId, f.viewer.user.id, f.owner.user.id);
    const before = protectedRecords();
    const snapshot = await f.viewer.caller.visitAnalysis.confirmedCommitments(f.ref);
    expect(snapshot).toMatchObject({ canWrite: false, canReview: false });
    expect(snapshot.items.find(item => item.id === f.item.id)).toMatchObject({ confirmation: "accepted", canUpdate: false });
    expect(protectedRecords()).toEqual(before);
    sqlite.prepare("UPDATE access_requests SET status='cancelled' WHERE id=?").run(grant.lastInsertRowid);
    await expect(f.viewer.caller.visitAnalysis.confirmedCommitments(f.ref)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
