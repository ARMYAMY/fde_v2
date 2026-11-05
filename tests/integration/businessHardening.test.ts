import {beforeAll,beforeEach,afterEach,afterAll,describe,it,expect,vi} from "vitest";
import {generateSQLiteDrizzleJson,generateSQLiteMigration} from "drizzle-kit/api";
import {eq} from "drizzle-orm";
import * as schema from "@db/schema";
vi.mock("../../api/queries/connection",async importOriginal=>{
 const original=await importOriginal<typeof import("../../api/queries/connection")>();
 const {default:Database}=await import("better-sqlite3"); const {drizzle}=await import("drizzle-orm/better-sqlite3");
 const sqlite=new Database(":memory:");sqlite.pragma("foreign_keys=ON");
 const db=drizzle(sqlite,{schema:await import("@db/schema")});
 return {...original,getDb:()=>db,getSqliteClient:()=>sqlite};
});
vi.mock("../../api/lib/env",async importOriginal=>{
 const original=await importOriginal<typeof import("../../api/lib/env")>();
 return {...original,env:{...original.env,featureProjectSpace:true,featureProjectPlan:true,featureProjectDocumentParse:true,featureProjectMemoryAi:true,featureProjectAiOrganizer:true,projectMemoryAiAudience:"owners"}};
});
import {getDb,getSqliteClient} from "../../api/queries/connection";
import type {AppRouter} from "../../api/router";
import {createApp} from "../../api/app";
import {createTRPCProxyClient,httpBatchLink} from "@trpc/client";
import superjson from "superjson";
import {issueAccessToken} from "../../api/services/authToken";
import {candidateDedupeKey} from "../../api/services/projectMemoryAi";
import {ProjectAiCandidateSchema} from "@contracts/projectMemoryAi";
import {LLM_CONFIG} from "../../api/lib/llm";
const db=getDb(),sqlite=getSqliteClient(),app=createApp();
function httpApi(token?:string){
 return createTRPCProxyClient<AppRouter>({links:[httpBatchLink({
  url:"http://fixture.invalid/api/trpc",transformer:superjson,
  headers:token?{Authorization:`Bearer ${token}`}:{},
  fetch:async(input,init)=>app.fetch(new Request(String(input),init)),
 })]});
}
beforeAll(async()=>{for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema)))sqlite.exec(sql);},30_000);
beforeEach(()=>sqlite.exec("SAVEPOINT business_hardening"));
afterEach(()=>{vi.restoreAllMocks();sqlite.exec("ROLLBACK TO business_hardening; RELEASE business_hardening");});
afterAll(()=>sqlite.close());
async function fixture(){
 const owner=db.insert(schema.users).values({username:"owner",status:"approved",passwordHash:"fixture"}).returning().get();
 const member=db.insert(schema.users).values({username:"member",status:"approved",passwordHash:"fixture"}).returning().get();
 const group=db.insert(schema.customerGroups).values({name:"Synthetic",normalizedName:"synthetic"}).returning().get();
 const project=db.insert(schema.projects).values({code:"TEST-001",name:"Synthetic",customerGroupId:group.id,ownerUserId:owner.id,accessLevel:"restricted"}).returning().get();
 for(const u of [owner,member])db.insert(schema.projectMembers).values({projectId:project.id,userId:u.id,role:u.id===owner.id?"owner":"member",createdBy:owner.id}).run();
 const admin=db.insert(schema.users).values({username:"admin",role:"admin",status:"approved",passwordHash:"fixture"}).returning().get();
 const clients=new Map(await Promise.all([owner,member,admin].map(async user=>[user.id,httpApi(await issueAccessToken(user.id,user.tokenVersion))] as const)));
 const caller=(id:number)=>clients.get(id)!;
 const source=db.insert(schema.sourceDocuments).values({projectId:project.id,customerGroupId:group.id,title:"Synthetic",sourceType:"meeting",contentText:"Synthetic evidence",createdBy:owner.id,occurredAt:new Date()}).returning().get();
 db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:source.id,parserType:"plain_text",parserVersion:"fixture",status:"ready",contentText:"Synthetic evidence"}).run();
 return {owner,member,admin,project,source,caller,api:caller(owner.id)};
}
describe("business authorization and identity regressions",()=>{
 it("hides old assigned and assigned-by-me tasks after membership revocation",async()=>{
  const f=await fixture();db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"task",code:"T1",title:"Protected task",ownerUserId:f.member.id,assignedBy:f.member.id,createdBy:f.owner.id}).run();
  const api=f.caller(f.member.id);expect(await api.projectPlan.myTasks.query()).toHaveLength(1);
  db.update(schema.projectMembers).set({leftAt:new Date()}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  expect(await api.projectPlan.myTasks.query()).toEqual([]);expect(await api.projectPlan.myTasks.query({assignedByMe:true})).toEqual([]);
  db.update(schema.projectMembers).set({leftAt:null}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  for(const assignedByMe of [false,true])expect(await api.projectPlan.myTasks.query({assignedByMe})).toHaveLength(1);
  db.update(schema.projectMembers).set({leftAt:new Date()}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  db.update(schema.projects).set({accessLevel:"internal"}).where(eq(schema.projects.id,f.project.id)).run();
  for(const assignedByMe of [false,true])expect(await api.projectPlan.myTasks.query({assignedByMe})).toHaveLength(1);
  await expect(httpApi().projectPlan.myTasks.query()).rejects.toMatchObject({data:{code:"UNAUTHORIZED"}});
 });
 it("honors confidential clearance even for still-assigned active members",async()=>{
  const f=await fixture();db.update(schema.projects).set({accessLevel:"confidential"}).where(eq(schema.projects.id,f.project.id)).run();
  db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"task",code:"T1",title:"Secret",ownerUserId:f.member.id,assignedBy:f.member.id,createdBy:f.owner.id}).run();
  for(const assignedByMe of [false,true])expect(await f.caller(f.member.id).projectPlan.myTasks.query({assignedByMe})).toEqual([]);
  db.update(schema.projectMembers).set({canViewConfidential:1}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  for(const assignedByMe of [false,true])expect(await f.caller(f.member.id).projectPlan.myTasks.query({assignedByMe})).toHaveLength(1);
  db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"task",code:"ADMIN",title:"Admin task",ownerUserId:f.admin.id,assignedBy:f.admin.id,createdBy:f.owner.id}).run();
  for(const assignedByMe of [false,true])expect(await f.caller(f.admin.id).projectPlan.myTasks.query({assignedByMe})).toHaveLength(1);
 });
 it("ignores forged stage actors and keeps state and history atomic on failure",async()=>{
  const f=await fixture();const c=db.insert(schema.customers).values({slug:"fixture",name:"Synthetic",data:{},stageId:1}).returning().get();
  await f.api.customer.updateStage.mutate({customerId:c.id,stageId:2,changedBy:f.member.id} as any);
  expect(db.select().from(schema.customerStageHistory).get()?.changedBy).toBe(f.owner.id);
  await f.api.customer.updateStage.mutate({customerId:c.id,stageId:2});
  expect(db.select().from(schema.customerStageHistory).all()).toHaveLength(1);
  await f.api.customer.updateStage.mutate({customerId:c.id,stageId:3});
  expect(db.select().from(schema.customerStageHistory).all().map(row=>row.changedBy)).toEqual([f.owner.id,f.owner.id]);
  sqlite.exec("CREATE TEMP TRIGGER reject_stage BEFORE INSERT ON customer_stage_history BEGIN SELECT RAISE(ABORT,'fixture history failure'); END");
  try {await expect(f.api.customer.updateStage.mutate({customerId:c.id,stageId:4})).rejects.toThrow();} finally {sqlite.exec("DROP TRIGGER reject_stage");}
  expect(db.select().from(schema.customerStageHistory).all()).toHaveLength(2);
  expect(db.select().from(schema.customers).get()?.stageId).toBe(3);
 });
 it("shares batch identity across entrypoints and invalidates it on project, model and source changes",async()=>{
  const f=await fixture(),input={projectId:f.project.id,sourceDocumentIds:[f.source.id]};
  const first=await f.api.projectMemory.requestAiAnalysis.mutate(input);
  expect((await f.api.projectMemory.requestProjectOrganize.mutate({...input,expectedMemoryRevision:0})).id).toBe(first.id);
  expect((await f.api.projectMemory.requestAiAnalysis.mutate(input)).id).toBe(first.id);
  expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
  db.update(schema.projects).set({memoryRevision:1}).where(eq(schema.projects.id,f.project.id)).run();
  const revised=await f.api.projectMemory.requestAiAnalysis.mutate(input);expect(revised.id).not.toBe(first.id);
  const original=LLM_CONFIG.model;LLM_CONFIG.model="different-fixture-model";
  try {expect((await f.api.projectMemory.requestAiAnalysis.mutate(input)).id).not.toBe(revised.id);} finally {LLM_CONFIG.model=original;}
  db.update(schema.sourceDocuments).set({version:1,contentText:"Changed synthetic evidence"}).where(eq(schema.sourceDocuments.id,f.source.id)).run();
  expect((await f.api.projectMemory.requestAiAnalysis.mutate(input)).id).not.toBe(revised.id);
 });
 it("refuses stale-batch confirmation but previews and confirms a fresh batch through authenticated HTTP",async()=>{
  const f=await fixture(),input={projectId:f.project.id,sourceDocumentIds:[f.source.id]};
  const old=await f.api.projectMemory.requestAiAnalysis.mutate(input);
  function candidate(run:typeof old,title:string){
   db.update(schema.projectAiRuns).set({status:"done"}).where(eq(schema.projectAiRuns.id,run.id)).run();
   const payload=ProjectAiCandidateSchema.parse({type:"requirement",version:1,operation:"create",sourceDocumentId:f.source.id,evidenceQuote:"Synthetic evidence",evidenceLocator:{kind:"text",start:0,end:18},title,customerStatement:null,businessValue:null,priority:"medium"});
   return db.insert(schema.projectAiCandidates).values({projectId:f.project.id,aiRunId:run.id,candidateType:"requirement",baseMemoryRevision:run.baseMemoryRevision,payloadJson:payload,sourceDocumentId:f.source.id,evidenceQuote:payload.evidenceQuote,evidenceLocatorJson:payload.evidenceLocator,dedupeKey:candidateDedupeKey(f.project.id,payload)}).returning().get();
  }
  const stale=candidate(old,"Old proposal");
  db.update(schema.projects).set({memoryRevision:1}).where(eq(schema.projects.id,f.project.id)).run();
  const staleInput={projectId:f.project.id,aiRunId:old.id,expectedMemoryRevision:1,items:[{candidateId:stale.id,expectedVersion:0,targetMode:"confirm" as const}]};
  await expect(f.api.projectMemory.previewAiReviewBatch.mutate(staleInput)).rejects.toMatchObject({data:{code:"CONFLICT"}});
  await expect(f.api.projectMemory.commitAiReviewBatch.mutate(staleInput)).rejects.toMatchObject({data:{code:"CONFLICT"}});
  expect(db.select().from(schema.requirements).all()).toEqual([]);
  const fresh=await f.api.projectMemory.requestAiAnalysis.mutate(input);
  expect(fresh.id).not.toBe(old.id);
  const current=candidate(fresh,"Current proposal");
  const freshInput={projectId:f.project.id,aiRunId:fresh.id,expectedMemoryRevision:1,items:[{candidateId:current.id,expectedVersion:0,targetMode:"confirm" as const}]};
  expect(await f.api.projectMemory.previewAiReviewBatch.mutate(freshInput)).toMatchObject({valid:true,selectedCount:1});
  await f.api.projectMemory.commitAiReviewBatch.mutate(freshInput);
  expect(db.select().from(schema.requirements).all()).toEqual([expect.objectContaining({title:"Current proposal",status:"confirmed",confirmedBy:f.owner.id})]);
  expect(db.select().from(schema.projectAiCandidates).where(eq(schema.projectAiCandidates.id,stale.id)).get()?.status).toBe("pending");
 });
 it("rolls back the history insert if the later stage update fails",async()=>{
  const f=await fixture();const c=db.insert(schema.customers).values({slug:"rollback",name:"Synthetic",data:{},stageId:1}).returning().get();
  sqlite.exec("CREATE TEMP TRIGGER reject_update BEFORE UPDATE OF stage_id ON customers BEGIN SELECT RAISE(ABORT,'fixture update failure'); END");
  try {await expect(f.api.customer.updateStage.mutate({customerId:c.id,stageId:2})).rejects.toThrow();} finally {sqlite.exec("DROP TRIGGER reject_update");}
  expect(db.select().from(schema.customerStageHistory).all()).toEqual([]);
  expect(db.select().from(schema.customers).get()?.stageId).toBe(1);
 });

});
