import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import * as schema from "@db/schema";
import * as materialTables from "@db/repositories/customer/visitMaterialSchema";
import { ActionItemCandidatePayloadSchema, VisitSummarySchema } from "@contracts/visitAnalysis";
import { buildVisitAnalysisSnapshot } from "../../domain/customer/visitAnalysisHistory";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "commitment-archive-read-352.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";

const app = createApp();
const db = getDb();
const sqlite = getSqliteClient();
const formalContent = "人工采用后确认的正式承诺";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...Object.fromEntries(Object.entries(schema).filter(([name]) => name !== "evidenceLinks")), ...materialTables,
  });
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(`CREATE TABLE customer_visit_analysis_history (
    summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
    material_version INTEGER NOT NULL, snapshot_json TEXT NOT NULL
  )`);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql", import.meta.url), "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT commitment_archive_read_352"));
afterEach(() => sqlite.exec("ROLLBACK TO commitment_archive_read_352; RELEASE commitment_archive_read_352"));
afterAll(() => sqlite.close());

function api(token?: string) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })] });
}

async function actor(username: string) {
  const user = db.insert(schema.users).values({ username, status: "approved", passwordHash: "synthetic-unused" }).returning().get();
  const token = await issueAccessToken(user.id, user.tokenVersion);
  return { user, token, api: api(token) };
}

function source(groupId: number, visitId: number, actorId: number, version: number, itemId?: number) {
  const quote = `PRIVATE-QUOTE-352-${version}`;
  const generatedContent = `PRIVATE-GENERATED-352-${version}`;
  const content = `合成纪要🙂\n${quote}\n版本${version}保留。`;
  const summary = VisitSummarySchema.parse({
    customerSnapshot: generatedContent, newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
    commitments: { byUs: [], byCustomer: [{
      content: generatedContent, dueDate: null, evidence: { quote }, suggestedRole: "sales",
      suggestedPriority: "normal", suggestionReason: "合成固定来源", existingItemId: itemId ?? null,
    }] },
  });
  const snapshot = buildVisitAnalysisSnapshot({ version, content }, summary, null);
  const saved = db.insert(schema.visitSummaries).values({
    customerId: visitId, version, summaryJson: summary, promptVersion: "fixture", model: "synthetic",
    inputHash: `source-${version}`, confirmState: "human_confirmed",
  }).returning().get();
  const candidate = db.insert(schema.extractionCandidates).values({
    customerGroupId: groupId, sourceVisitId: visitId, sourceSummaryId: saved.id, candidateType: "action_item",
    operation: itemId == null ? "create" : "attach_evidence", targetEntityId: itemId ?? null,
    payloadVersion: 1, payloadJson: ActionItemCandidatePayloadSchema.parse({
      type: "action_item", version: 1, content: formalContent, owner: "customer", dueDate: null,
      suggestedRole: null, suggestedPriority: null, suggestionReason: "PRIVATE-PAYLOAD-352",
    }),
    evidenceQuote: quote, evidenceStart: content.indexOf(quote), evidenceEnd: content.indexOf(quote) + quote.length,
    dedupeKey: `source-${version}`, status: "accepted", acceptedEntityType: "action_item", acceptedEntityId: itemId ?? null,
    reviewedBy: actorId, reviewedAt: new Date(1_800_000_000_000), model: "synthetic", promptVersion: "fixture",
  }).returning().get();
  sqlite.prepare("INSERT INTO customer_visit_analysis_history(summary_id,material_version,snapshot_json) VALUES (?,?,?)")
    .run(saved.id, version, JSON.stringify({ ...snapshot, candidateBindings: { [snapshot.candidates[0].id]: candidate.id } }));
  const task = db.insert(schema.analysisTasks).values({
    customerId: visitId, customerGroupId: groupId, type: "visit_analysis", status: "done", resultId: saved.id, createdBy: actorId,
  }).returning().get();
  const batch = db.insert(materialTables.visitMaterialBatches).values({
    visitId, submissionId: `batch-${version}`, requestHash: `batch-${version}`, createdBy: actorId,
  }).returning().get();
  db.insert(materialTables.visitMaterials).values({
    visitId, version, content, fileName: `PRIVATE-FILE-352-${version}.txt`, requestHash: `body-${version}`,
  }).run();
  db.insert(materialTables.visitMaterialVersions).values({ visitId, version, batchId: batch.id }).run();
  db.insert(materialTables.visitMaterialRuns).values({
    taskId: task.id, customerGroupId: groupId, visitId, version, batchId: batch.id,
    requestedBy: actorId, requestId: `run-${version}`,
  }).run();
  return { candidate, snapshot, summaryId: saved.id, taskId: task.id, quote, generatedContent, content, version,
    ref: { customerGroupId: groupId, visitId, batchId: batch.id, version, taskId: task.id, summaryId: saved.id } };
}

async function fixture() {
  const owner = await actor("archive-owner");
  const reader = await actor("archive-reader");
  const outsider = await actor("archive-outsider");
  const group = db.insert(schema.customerGroups).values({ name: "虚构累计承诺客户", normalizedName: "虚构累计承诺客户" }).returning().get();
  db.insert(schema.customerMasterProfiles).values({ customerGroupId: group.id, initialFollowerUserId: owner.user.id }).run();
  const visit = db.insert(schema.customers).values({
    name: group.name, slug: "archive-source-352", customerGroupId: group.id, userId: owner.user.id, data: {}, source: "upload",
  }).returning().get();
  const original = source(group.id, visit.id, owner.user.id, 1);
  const item = db.insert(schema.actionItems).values({
    customerGroupId: group.id, sourceVisitId: visit.id, sourceSummaryId: original.summaryId,
    sourceType: "accepted_ai_candidate", sourceRefId: original.candidate.id, fingerprint: "accepted-archive-352",
    content: formalContent, owner: "customer", dueDate: "2027-01-10", statusSource: "human", confirmedBy: owner.user.id,
  }).returning().get();
  db.update(schema.extractionCandidates).set({ acceptedEntityId: item.id }).where(eq(schema.extractionCandidates.id, original.candidate.id)).run();
  sqlite.prepare(`INSERT INTO access_requests(object_type,object_id,applicant_id,reason,status,processed_by,processed_at)
    VALUES ('customer',?,?, '合成只读授权','approved',?,?)`).run(group.id, reader.user.id, owner.user.id, 1_800_000_000);
  return { owner, reader, outsider, groupId: group.id, visitId: visit.id, original, item,
    input: { groupId: group.id, itemId: item.id, candidateId: original.candidate.id } };
}

describe("#352 real HTTP authorized commitment archive reads", () => {
  it("returns only adopted current facts and controlled before/after values across sessions", async () => {
    const f = await fixture();
    const unlinked = db.insert(schema.customers).values({
      name: "虚构未归组旧客户", slug: "archive-unlinked-352", data: {}, userId: f.owner.user.id,
    }).returning().get();
    for (const [sourceType, fingerprint] of [["visit_commitment", "old"], ["milestone", "system"]]) {
      db.insert(schema.actionItems).values({ customerGroupId: f.groupId, sourceVisitId: f.visitId,
        content: "非采用历史内容", owner: "customer", sourceType, fingerprint,
        statusSource: "human", confirmedBy: f.owner.user.id, confirmedAt: new Date() }).run();
    }
    db.update(schema.actionItems).set({ content: "后续正式人工编辑", version: 2 }).where(eq(schema.actionItems.id, f.item.id)).run();
    db.insert(schema.actionItemEvents).values({
      actionItemId: f.item.id, eventType: "created_from_accepted_candidate", createdBy: f.owner.user.id,
      newValueJson: { candidateId: f.original.candidate.id, decision: "create", before: null,
        after: { content: formalContent, owner: "customer", dueDate: null, quote: "PRIVATE-EVENT-352" },
        quote: "PRIVATE-EVENT-352", payload: { content: "PRIVATE-PAYLOAD-352" } },
    }).run();
    const first = await f.owner.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(first).toMatchObject({ groupId: f.groupId, unverifiedCount: 1, systemCount: 1,
      items: [{ id: f.item.id, content: "后续正式人工编辑", version: 2, adoptedBy: f.owner.user.id,
        changes: [{ after: { content: formalContent, owner: "customer", dueDate: null } }] }] });
    expect(first.items).toHaveLength(1);
    expect(await api(f.owner.token).actionItem.confirmedArchive.query({ groupId: f.groupId })).toEqual(first);
    expect(db.select().from(schema.customers).where(eq(schema.customers.id, unlinked.id)).get()?.customerGroupId).toBeNull();
    for (const secret of [f.original.quote, f.original.generatedContent, "PRIVATE-FILE-352", "PRIVATE-PAYLOAD-352", "PRIVATE-EVENT-352"]) {
      expect(JSON.stringify(first)).not.toContain(secret);
    }
  });

  it("adapts an unbound legacy candidate only with a unique full original match", async () => {
    const f = await fixture();
    sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=? WHERE summary_id=?")
      .run(JSON.stringify(f.original.snapshot), f.original.summaryId);
    const payloadJson = { ...f.original.candidate.payloadJson, content: f.original.generatedContent };
    db.update(schema.extractionCandidates).set({ payloadJson }).where(eq(schema.extractionCandidates.id, f.input.candidateId)).run();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({ status: "available" });
    const duplicate = db.insert(schema.extractionCandidates).values({
      customerGroupId: f.groupId, sourceVisitId: f.visitId, sourceSummaryId: f.original.summaryId,
      candidateType: "action_item", operation: "create", payloadVersion: 1, payloadJson,
      evidenceQuote: f.original.candidate.evidenceQuote, evidenceStart: f.original.candidate.evidenceStart,
      evidenceEnd: f.original.candidate.evidenceEnd, dedupeKey: "ambiguous-legacy-352", model: "synthetic", promptVersion: "fixture",
    }).returning().get();
    expect(duplicate.id).not.toBe(f.input.candidateId);
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({ status: "unavailable", reason: "citation_unavailable" });
  });

  it("uses the controlled acceptance event to recover an edited legacy candidate source", async () => {
    const f = await fixture();
    sqlite.prepare("UPDATE customer_visit_analysis_history SET snapshot_json=? WHERE summary_id=?")
      .run(JSON.stringify(f.original.snapshot), f.original.summaryId);
    const event = db.insert(schema.actionItemEvents).values({
      actionItemId: f.item.id, eventType: "created_from_accepted_candidate", createdBy: f.owner.user.id,
      newValueJson: { candidateId: f.input.candidateId, snapshotCandidateId: f.original.snapshot.candidates[0].id,
        ref: f.original.ref, decision: "create" },
    }).returning().get();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({
      status: "available", ref: f.original.ref, citation: { quote: f.original.quote },
    });
    db.update(schema.actionItemEvents).set({ newValueJson: {
      ...event.newValueJson, ref: { ...f.original.ref, taskId: f.original.taskId + 99 },
    } }).where(eq(schema.actionItemEvents.id, event.id)).run();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input))
      .toMatchObject({ status: "unavailable", reason: "citation_unavailable" });
  });

  it("reads the actual update decision from its accepted event while preserving generated operation", async () => {
    const f = await fixture();
    const added = source(f.groupId, f.visitId, f.owner.user.id, 2, f.item.id);
    expect(added.candidate.operation).toBe("attach_evidence");
    db.insert(schema.actionItemEvents).values({
      actionItemId: f.item.id, eventType: "candidate_accepted_update", createdBy: f.owner.user.id,
      newValueJson: { candidateId: added.candidate.id, snapshotCandidateId: added.snapshot.candidates[0].id,
        ref: added.ref, decision: "update" },
    }).run();
    const archive = await f.owner.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(archive.items[0].sources.find(row => row.candidateId === added.candidate.id))
      .toMatchObject({ status: "available", operation: "update", reviewedBy: f.owner.user.id });
    expect(db.select().from(schema.extractionCandidates).where(eq(schema.extractionCandidates.id, added.candidate.id)).get()?.operation)
      .toBe("attach_evidence");
  });

  it("keeps raw sources private for a master-only reader and rechecks withdrawn grants", async () => {
    const f = await fixture();
    const archive = await f.reader.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(archive.items[0].content).toBe(formalContent);
    expect(archive.items[0].sources).toEqual([{ candidateId: f.original.candidate.id, status: "unavailable", reason: "forbidden" }]);
    expect(await f.reader.api.actionItem.commitmentSource.query(f.input)).toEqual(archive.items[0].sources[0]);
    for (const secret of [f.original.quote, f.original.generatedContent, "PRIVATE-FILE-352", "PRIVATE-PAYLOAD-352"]) {
      expect(JSON.stringify(archive)).not.toContain(secret);
    }
    await expect(f.outsider.api.actionItem.confirmedArchive.query({ groupId: f.groupId })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    sqlite.prepare("UPDATE access_requests SET status='cancelled' WHERE applicant_id=?").run(f.reader.user.id);
    await expect(f.reader.api.actionItem.commitmentSource.query(f.input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });

  it("authorizes each source independently when one adopted commitment cites visits with different creators", async () => {
    const f = await fixture();
    const readableVisit = db.insert(schema.customers).values({
      name: "合成另一次拜访", slug: "archive-mixed-source-352", customerGroupId: f.groupId,
      userId: f.reader.user.id, data: {}, source: "upload",
    }).returning().get();
    const readable = source(f.groupId, readableVisit.id, f.reader.user.id, 2, f.item.id);
    const archive = await f.reader.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(archive.items[0].sources).toEqual([
      { candidateId: f.original.candidate.id, status: "unavailable", reason: "forbidden" },
      expect.objectContaining({ candidateId: readable.candidate.id, status: "available", ref: readable.ref }),
    ]);
    const denied = await f.reader.api.actionItem.commitmentSource.query(f.input);
    expect(denied).toEqual({ candidateId: f.original.candidate.id, status: "unavailable", reason: "forbidden" });
    const readableInput = { ...f.input, candidateId: readable.candidate.id };
    const allowed = await f.reader.api.actionItem.commitmentSource.query(readableInput);
    expect(allowed).toMatchObject({ status: "available", ref: readable.ref,
      citation: { quote: readable.quote }, material: { content: readable.content } });
    for (const secret of [f.original.quote, f.original.generatedContent, "PRIVATE-FILE-352-1.txt"]) {
      expect(JSON.stringify({ archive, denied, allowed })).not.toContain(secret);
    }
    db.update(schema.customers).set({ userId: f.owner.user.id }).where(eq(schema.customers.id, readableVisit.id)).run();
    expect(await f.reader.api.actionItem.commitmentSource.query(readableInput))
      .toEqual({ candidateId: readable.candidate.id, status: "unavailable", reason: "forbidden" });
    const withdrawn = await f.reader.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(withdrawn.items[0].sources).toEqual([
      { candidateId: f.original.candidate.id, status: "unavailable", reason: "forbidden" },
      { candidateId: readable.candidate.id, status: "unavailable", reason: "forbidden" },
    ]);
    expect(JSON.stringify(withdrawn)).not.toContain(readable.quote);
    expect(JSON.stringify(withdrawn)).not.toContain(readable.generatedContent);
  });

  it("rejects mixed valid item and source identities from two real customers even when the actor can read both", async () => {
    const f = await fixture();
    const otherGroup = db.insert(schema.customerGroups).values({
      name: "合成第二客户", normalizedName: "合成第二客户",
    }).returning().get();
    db.insert(schema.customerMasterProfiles).values({ customerGroupId: otherGroup.id, initialFollowerUserId: f.owner.user.id }).run();
    const otherVisit = db.insert(schema.customers).values({
      name: otherGroup.name, slug: "archive-other-customer-352", customerGroupId: otherGroup.id,
      userId: f.owner.user.id, data: {}, source: "upload",
    }).returning().get();
    const otherSource = source(otherGroup.id, otherVisit.id, f.owner.user.id, 2);
    const otherItem = db.insert(schema.actionItems).values({
      customerGroupId: otherGroup.id, sourceVisitId: otherVisit.id, sourceSummaryId: otherSource.summaryId,
      sourceType: "accepted_ai_candidate", sourceRefId: otherSource.candidate.id, fingerprint: "accepted-other-customer-352",
      content: "第二客户的已确认承诺", owner: "customer", statusSource: "human", confirmedBy: f.owner.user.id,
    }).returning().get();
    db.update(schema.extractionCandidates).set({ acceptedEntityId: otherItem.id })
      .where(eq(schema.extractionCandidates.id, otherSource.candidate.id)).run();
    const otherInput = { groupId: otherGroup.id, itemId: otherItem.id, candidateId: otherSource.candidate.id };
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({ status: "available" });
    expect(await f.owner.api.actionItem.commitmentSource.query(otherInput)).toMatchObject({ status: "available" });
    for (const mixed of [
      { ...f.input, groupId: otherGroup.id }, { ...f.input, itemId: otherItem.id },
      { ...f.input, candidateId: otherSource.candidate.id }, { ...otherInput, candidateId: f.original.candidate.id },
      { ...otherInput, groupId: f.groupId },
    ]) {
      await expect(f.owner.api.actionItem.commitmentSource.query(mixed))
        .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    }
    expect((await f.owner.api.actionItem.confirmedArchive.query({ groupId: f.groupId })).items.map(item => item.id)).toEqual([f.item.id]);
    expect((await f.owner.api.actionItem.confirmedArchive.query({ groupId: otherGroup.id })).items.map(item => item.id)).toEqual([otherItem.id]);
  });

  it("resolves every accepted source to its original material and analysis after a newer version", async () => {
    const f = await fixture();
    const added = source(f.groupId, f.visitId, f.owner.user.id, 2, f.item.id);
    db.update(schema.actionItems).set({ evidenceQuote: added.quote, proposalSummaryId: added.summaryId })
      .where(eq(schema.actionItems.id, f.item.id)).run();
    const archive = await f.owner.api.actionItem.confirmedArchive.query({ groupId: f.groupId });
    expect(archive.items[0].sources.map(row => row.candidateId)).toEqual([f.original.candidate.id, added.candidate.id]);
    const first = await f.owner.api.actionItem.commitmentSource.query(f.input);
    expect(first).toMatchObject({ status: "available", ref: { summaryId: f.original.summaryId, taskId: f.original.taskId, version: 1 },
      material: { version: 1, content: f.original.content }, citation: { quote: f.original.quote },
      generatedSummary: { customerSnapshot: f.original.generatedContent } });
    expect(await f.owner.api.actionItem.commitmentSource.query({ ...f.input, candidateId: added.candidate.id }))
      .toMatchObject({ status: "available", ref: { summaryId: added.summaryId, version: 2 }, citation: { quote: added.quote } });
  });

  it("reports deleted, unbound and ambiguous sources without returning raw data", async () => {
    const f = await fixture();
    db.update(schema.customers).set({ source: "deleted" }).where(eq(schema.customers.id, f.visitId)).run();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toEqual({ candidateId: f.input.candidateId, status: "unavailable", reason: "source_missing" });
    db.update(schema.customers).set({ source: "upload" }).where(eq(schema.customers.id, f.visitId)).run();
    db.update(schema.analysisTasks).set({ resultId: null }).where(eq(schema.analysisTasks.id, f.original.taskId)).run();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({ status: "unavailable", reason: "fixed_result_missing" });
    db.update(schema.analysisTasks).set({ resultId: f.original.summaryId }).where(eq(schema.analysisTasks.id, f.original.taskId)).run();
    db.update(materialTables.visitMaterials).set({ content: `${f.original.content}\n${f.original.quote}` }).run();
    expect(await f.owner.api.actionItem.commitmentSource.query(f.input)).toMatchObject({ status: "unavailable", reason: "citation_unavailable" });
  });

  it("rejects foreign source identities, anonymous and disabled sessions", async () => {
    const f = await fixture();
    await expect(f.owner.api.actionItem.commitmentSource.query({ ...f.input, itemId: f.item.id + 99 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(f.owner.api.actionItem.commitmentSource.query({ ...f.input, candidateId: f.input.candidateId + 99 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    await expect(api().actionItem.confirmedArchive.query({ groupId: f.groupId })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, f.owner.user.id)).run();
    await expect(f.owner.api.actionItem.commitmentSource.query(f.input)).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });
});
