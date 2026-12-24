// Exercise the same frozen material and model boundary as the #209 integration fixture.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { revisions } from "@db/repositories/customer/knowledgeRevisions";
import { reviews,receipts,decisions } from "@db/repositories/knowledge-pack/reviews";
import { commitRound } from "../../api/application/knowledge-pack/review";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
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
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "review-round-374.sqlite"));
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

const requestId = "11111111-1111-4111-8111-111111111111";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...Object.fromEntries(Object.entries(schema).filter(([name]) => name !== "evidenceLinks")),
    ...materialTables, reviews, receipts, decisions, revisions,
  });
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql",import.meta.url),"utf8"));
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
  db.insert(schema.groupRoleAssignments).values({ customerGroupId: saved.customerGroupId, userId: viewer.user.id, role: "observer", updatedBy: owner.user.id }).run();
  return { owner, viewer, outsider, visit, first: { ...visit, batchId: firstBatch.id, version: 1 } };
}
function modelResult(text = "客户同意提供验收清单。") {
  return VisitSummarySchema.parse({ customerSnapshot: text, newNeeds: [{content:"验收清单",evidence:{quote:text}}], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对", commitments: { byUs: [], byCustomer: [{ content: text, evidence: { quote: text }, dueDate: null, suggestedRole: "sales", suggestedPriority: "normal", suggestionReason: "合成验证", existingItemId: null }] } });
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

it("uses one transaction for selected fixed needs and commitments, including a lost response",async()=>{
  const {owner,ref}=await completed();
  const api=owner.caller.knowledgePack;
  const review=await api.prepareReview(ref);
  expect(review.candidates.map(c=>c.adoption)).toEqual(expect.arrayContaining(["need","commitment"]));
  const round={requestId:randomUUID(),reviewId:review.reviewId,expectedReviewVersion:review.version,
    expectedArchive:review.archiveToken,decisions:review.candidates.filter(c=>c.adoption)
      .map(c=>({candidateKey:c.candidateKey,decision:"adopt" as const}))};
  await expect(api.adopt({...round,expectedArchive:"0".repeat(64)})).rejects.toMatchObject({code:"CONFLICT"});
  sqlite.exec("CREATE TRIGGER stop_receipt BEFORE INSERT ON knowledge_adoption_receipts BEGIN SELECT RAISE(ABORT,'late failure'); END;");
  await expect(api.adopt(round)).rejects.toThrow();
  expect(db.select().from(revisions).all()).toHaveLength(0);
  expect(db.select().from(schema.actionItems).all()).toHaveLength(0);
  sqlite.exec("DROP TRIGGER stop_receipt");
  const saved=await api.adopt(round);
  expect(saved.itemRefs).toHaveLength(2);
  expect(await api.adopt(round)).toMatchObject({replay:true,itemRefs:saved.itemRefs});
  expect(db.select().from(revisions).all()).toHaveLength(1);
  expect(db.select().from(schema.actionItems).all()).toHaveLength(1);
  expect((await api.getReview({source:ref}))?.stale).toBe(false);
});

it("recovers the same review and receipt across sessions without another model call",async()=>{
  const {owner,viewer,ref,chat} = await completed();
  const api = owner.caller.knowledgePack;
  expect(await api.getReview({source:ref})).toBeNull();
  const review = await api.prepareReview(ref);
  expect((await api.prepareReview(ref)).reviewId).toBe(review.reviewId);
  await expect(viewer.caller.knowledgePack.getReview({reviewId:review.reviewId})).rejects.toMatchObject({code:"FORBIDDEN"});
  const candidateKey = review.candidates[0].candidateKey;
  const round = {requestId:randomUUID(),reviewId:review.reviewId,expectedReviewVersion:1,
    decisions:[{candidateKey,decision:"defer" as const}]};
  const result = await api.adopt(round);
  const next = appRouter.createCaller({user:owner.user,req:new Request("http://fixture.invalid"),
    resHeaders:new Headers()}).knowledgePack;
  expect((await next.getReview({source:ref}))?.candidates[0].status).toBe("defer");
  expect(await next.getReceipt({requestId:round.requestId})).toMatchObject({reviewVersion:2,visitId:ref.visitId});
  expect(await next.adopt(round)).toMatchObject({...result,replay:true});
  await expect(next.adopt({...round,decisions:[{candidateKey,decision:"reject"}]})).rejects.toMatchObject({code:"CONFLICT"});
  await next.adopt({...round,requestId:randomUUID(),expectedReviewVersion:2,decisions:[{candidateKey,decision:"reject"}]});
  expect((await api.getReview({reviewId:review.reviewId}))?.candidates[0].status).toBe("reject");
  await expect(next.adopt({...round,requestId:randomUUID(),expectedReviewVersion:3})).rejects.toThrow();
  expect(db.select().from(receipts).all()).toHaveLength(2);
  expect(db.select().from(schema.customers).all()).toHaveLength(1);
  expect(chat).toHaveBeenCalledTimes(1);
  db.update(schema.customers).set({source:"deleted"}).run();
  await expect(next.getReceipt({requestId:round.requestId})).rejects.toMatchObject({code:"FORBIDDEN"});
  await expect(next.adopt(round)).rejects.toMatchObject({code:"FORBIDDEN"});
});

it("requires a real domain writer and rolls it back when the final decision fails",async()=>{
  const {owner,ref} = await completed();
  const api = owner.caller.knowledgePack;
  const review = await api.prepareReview(ref);
  const candidateKey = review.candidates[0].candidateKey;
  const round = {requestId:randomUUID(),reviewId:review.reviewId,expectedReviewVersion:1,
    decisions:[{candidateKey,decision:"adopt" as const}]};
  await expect(api.adopt(round)).rejects.toThrow();
  sqlite.exec("CREATE TRIGGER fail_decision BEFORE INSERT ON knowledge_review_decisions BEGIN SELECT RAISE(ABORT,'last write'); END;");
  const writer = vi.fn();
  expect(()=>commitRound(owner.user,round,tx=>{
    writer();
    tx.update(schema.customers).set({summary:"must roll back"}).where(eq(schema.customers.id,ref.visitId)).run();
    return [{candidateKey,id:ref.visitId,version:1}];
  })).toThrow();
  expect(writer).toHaveBeenCalledOnce();
  expect(db.select().from(schema.customers).get()?.summary).not.toBe("must roll back");
  expect(await api.getReceipt({requestId:round.requestId})).toBeNull();
  expect((await api.getReview({source:ref}))?.version).toBe(1);
});
