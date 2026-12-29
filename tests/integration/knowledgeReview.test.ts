// Exercise the same frozen material and model boundary as the #209 integration fixture.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { revisions } from "@db/repositories/customer/knowledgeRevisions";
import { reviews,receipts,decisions } from "@db/repositories/knowledge-pack/reviews";
import { knowledgeSnapshot } from "../../api/application/customer/knowledgeSnapshot";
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
async function fixture(content = original) {
  const owner = actor("resume-owner");
  const viewer = actor("resume-viewer");
  const outsider = actor("resume-outsider");
  const saved = await owner.caller.customer.saveVisitMaterials({ submissionId: requestId, newCustomerName: "虚构版本客户", content });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const firstBatch = db.select().from(materialTables.visitMaterialBatches).where(eq(materialTables.visitMaterialBatches.visitId, saved.visitId)).get()!;
  db.insert(schema.groupRoleAssignments).values({ customerGroupId: saved.customerGroupId, userId: viewer.user.id, role: "observer", updatedBy: owner.user.id }).run();
  return { owner, viewer, outsider, visit, first: { ...visit, batchId: firstBatch.id, version: 1 } };
}
function modelResult(text = "客户同意提供验收清单。") {
  return VisitSummarySchema.parse({ customerSnapshot: text, newNeeds: [{content:"验收清单",evidence:{quote:text}}], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对", commitments: { byUs: [], byCustomer: [{ content: text, evidence: { quote: text }, dueDate: null, suggestedRole: "sales", suggestedPriority: "normal", suggestionReason: "合成验证", existingItemId: null }] } });
}
function model(text?:string) {
  vi.spyOn(resources, "withAiActor").mockImplementation((_actorId, work) => work());
  return vi.spyOn(llm, "chatJson").mockResolvedValue(modelResult(text) as never);
}
async function execute(taskId: number) {
  const claim = await claimAnalysisTask(taskId);
  expect(claim).not.toBeNull();
  await runVisitAnalysis(taskId, { version: claim!.version });
}

async function completed(text?:string) {
  const f = await fixture(text);
  const chat = model(text);
  const task = await f.owner.caller.visitAnalysis.organizeMaterialBatch({ ...f.first, requestId });
  await execute(task.taskId);
  const material = await f.owner.caller.visitAnalysis.getMaterialBatch(f.first);
  const ref = { ...f.first, taskId: task.taskId, summaryId: material.resultId! };
  const result = await f.owner.caller.visitAnalysis.materialResult(ref);
  return { ...f, ref, result, chat };
}

it("masks names in fixed candidates and evidence on first read and resume",async()=>{
  const {owner,ref}=await completed("林晓舟同意提供验收清单。");
  db.insert(schema.stakeholders).values({customerId:ref.visitId,role:"联系人",speaker:"林晓舟"}).run();
  const api=owner.caller.knowledgePack;
  const first=await api.prepareReview(ref);
  for (const view of [first,await api.getReview({reviewId:first.reviewId}),await api.getReview({source:ref})]) {
    expect(JSON.stringify(view)).not.toContain("林晓舟");
    expect(view?.candidates).toContainEqual(expect.objectContaining({
      content:expect.stringContaining("林**"),evidence:expect.objectContaining({quote:expect.stringContaining("林**")}),
    }));
  }
});

it.each([randomUUID(),"request-374-A"])("persists a new visit receipt %s, checks ownership on resume and rolls back failed receipts",async(id)=>{
  const owner=actor("owner"), other=actor("other");
  const input={requestId:id,visit:{slug:"ignored",name:"合成回执",industry:"制造业",
    data:{customer_summary:"核对后"},transcriptText:original}};
  const api=owner.caller.knowledgePack;
  sqlite.exec("CREATE TRIGGER stop_new_receipt BEFORE INSERT ON knowledge_adoption_receipts BEGIN SELECT RAISE(ABORT,'late failure'); END;");
  await expect(api.adopt(input)).rejects.toThrow();
  expect(db.select().from(schema.customers).all()).toHaveLength(0);
  expect(db.select().from(materialTables.visitMaterials).all()).toHaveLength(0);
  sqlite.exec("DROP TRIGGER stop_new_receipt");
  const saved=await api.adopt(input);
  const next=appRouter.createCaller({user:owner.user,req:new Request("http://fixture.invalid"),resHeaders:new Headers()}).knowledgePack;
  const key={requestId:input.requestId};
  expect(await next.getReceipt(key)).toMatchObject({submission:true,slug:saved.slug,visitId:saved.visitId,fields:["customer_summary"]});
  expect(await next.adopt(input)).toMatchObject({replay:true,visitId:saved.visitId});
  expect(db.select().from(decisions).all()).toHaveLength(1);
  expect(await other.caller.knowledgePack.getReceipt(key)).toBeNull();
  db.update(schema.customerMasterProfiles).set({initialFollowerUserId:other.user.id}).run();
  await expect(next.getReceipt(key)).rejects.toMatchObject({code:"FORBIDDEN"});
  await expect(next.adopt(input)).rejects.toMatchObject({code:"FORBIDDEN"});
});

it("updates only reviewed archive fields against the exact prior snapshot and visit version",async()=>{
  const owner=actor("archive-owner");
  const api=owner.caller.knowledgePack;
  const visit={name:"合成累计",slug:"ignored",transcriptText:original,
    data:{customer_summary:"首轮",business_pain_points:[{pain:"交付周期"}],talk_tracks:[{script:"未选话术"}]},
    archive:{choices:[{key:"fact-overview-0",value:"首轮"},{key:"fact-pain-0",value:"交付周期"}]}};
  const first=await api.adopt({requestId:randomUUID(),visit});
  const customerGroupId=first.customerGroupId;
  const snapshot=knowledgeSnapshot(owner.user,customerGroupId);
  expect(snapshot.items.map(i=>i.value).sort()).toEqual(["交付周期","首轮"]);
  expect(snapshot.items.every(i=>i.sourceRefs[0].visitId===first.visitId)).toBe(true);
  const next={requestId:randomUUID(),customerGroupId,visit:{...visit,customerGroupId,
    data:{customer_summary:"复访"},archive:{expectedSnapshotVersion:snapshot.snapshotVersion,
      choices:[{key:"fact-overview-0",value:"复访"}]}}};
  await expect(api.adopt({...next,visit:{...next.visit,data:{customer_summary:"被改写"}}})).rejects.toMatchObject({code:"CONFLICT"});
  const second=await api.adopt(next);
  await expect(api.adopt({...next,requestId:randomUUID()})).rejects.toMatchObject({code:"CONFLICT"});
  const rows=knowledgeSnapshot(owner.user,customerGroupId).items;
  expect(rows.find(i=>i.fieldKey==="pain")).toMatchObject({revision:1,value:"交付周期"});
  expect(rows.find(i=>i.fieldKey==="overview")).toMatchObject({revision:2,value:"复访",sourceRefs:[{visitId:second.visitId}]});
  expect(db.select().from(schema.customers).all()).toHaveLength(2);
});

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

it("lets a currently authorized admin resume a disabled creator's review without sharing receipts",async()=>{
  const {owner,viewer,ref}=await completed();
  const first=await owner.caller.knowledgePack.prepareReview(ref);
  const {reviewId}=first;
  const requestId=randomUUID();
  await owner.caller.knowledgePack.adopt({requestId,reviewId,expectedReviewVersion:1,
    decisions:[{candidateKey:first.candidates[0].candidateKey,decision:"reject"}]});
  db.update(schema.users).set({status:"disabled"}).where(eq(schema.users.id,owner.user.id)).run();
  await expect(owner.caller.knowledgePack.getReview({reviewId})).rejects.toThrow();
  await expect(viewer.caller.knowledgePack.prepareReview(ref)).rejects.toMatchObject({code:"FORBIDDEN"});
  const user=db.insert(schema.users).values({username:"resume-admin",status:"approved",
    role:"admin",passwordHash:"synthetic-not-used"}).returning().get();
  const admin=appRouter.createCaller({user,req:new Request("http://fixture.invalid"),resHeaders:new Headers()}).knowledgePack;
  const resumed=await admin.prepareReview(ref);
  expect(resumed).toMatchObject({reviewId,version:2});
  expect(resumed.candidates[0].status).toBe("reject");
  expect(await admin.getReceipt({requestId})).toBeNull();
  const round={reviewId,requestId,expectedReviewVersion:2,
    decisions:[{candidateKey:first.candidates[1].candidateKey,decision:"defer" as const}]};
  await expect(admin.adopt({...round,expectedReviewVersion:1})).rejects.toThrow();
  await admin.adopt(round);
  expect(await admin.adopt(round)).toMatchObject({replay:true,reviewVersion:3});
  expect((await admin.getReview({reviewId}))?.candidates[1].status).toBe("defer");
  expect(db.select().from(reviews).all()).toHaveLength(1);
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
