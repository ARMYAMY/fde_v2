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
import {appRouter} from "../../api/router";
import {LLM_CONFIG} from "../../api/lib/llm";
const db=getDb(),sqlite=getSqliteClient();
beforeAll(async()=>{for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema)))sqlite.exec(sql);},30_000);
beforeEach(()=>sqlite.exec("SAVEPOINT business_hardening"));
afterEach(()=>{vi.restoreAllMocks();sqlite.exec("ROLLBACK TO business_hardening; RELEASE business_hardening");});
afterAll(()=>sqlite.close());
function fixture(){
 const owner=db.insert(schema.users).values({username:"owner",status:"approved",passwordHash:"fixture"}).returning().get();
 const member=db.insert(schema.users).values({username:"member",status:"approved",passwordHash:"fixture"}).returning().get();
 const group=db.insert(schema.customerGroups).values({name:"Synthetic",normalizedName:"synthetic"}).returning().get();
 const project=db.insert(schema.projects).values({code:"TEST-001",name:"Synthetic",customerGroupId:group.id,ownerUserId:owner.id,accessLevel:"restricted"}).returning().get();
 for(const u of [owner,member])db.insert(schema.projectMembers).values({projectId:project.id,userId:u.id,role:u.id===owner.id?"owner":"member",createdBy:owner.id}).run();
 const caller=(id:number)=>appRouter.createCaller({user:{id,role:"user",username:"fixture",displayName:null},req:new Request("http://fixture.invalid"),resHeaders:new Headers()});
 const source=db.insert(schema.sourceDocuments).values({projectId:project.id,customerGroupId:group.id,title:"Synthetic",sourceType:"meeting",contentText:"Synthetic evidence",createdBy:owner.id,occurredAt:new Date()}).returning().get();
 db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:source.id,parserType:"plain_text",parserVersion:"fixture",status:"ready",contentText:"Synthetic evidence"}).run();
 return {owner,member,project,source,caller,api:caller(owner.id)};
}
describe("business authorization and identity regressions",()=>{
 it("hides old assigned and assigned-by-me tasks after membership revocation",async()=>{
  const f=fixture();db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"task",code:"T1",title:"Protected task",ownerUserId:f.member.id,assignedBy:f.member.id,createdBy:f.owner.id}).run();
  const api=f.caller(f.member.id);expect(await api.projectPlan.myTasks()).toHaveLength(1);
  db.update(schema.projectMembers).set({leftAt:new Date()}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  expect(await api.projectPlan.myTasks()).toEqual([]);expect(await api.projectPlan.myTasks({assignedByMe:true})).toEqual([]);
 });
 it("honors confidential clearance even for still-assigned active members",async()=>{
  const f=fixture();db.update(schema.projects).set({accessLevel:"confidential"}).where(eq(schema.projects.id,f.project.id)).run();
  db.insert(schema.projectPlanItems).values({projectId:f.project.id,itemType:"task",code:"T1",title:"Secret",ownerUserId:f.member.id,createdBy:f.owner.id}).run();
  expect(await f.caller(f.member.id).projectPlan.myTasks()).toEqual([]);
  db.update(schema.projectMembers).set({canViewConfidential:1}).where(eq(schema.projectMembers.userId,f.member.id)).run();
  expect(await f.caller(f.member.id).projectPlan.myTasks()).toHaveLength(1);
 });
 it("ignores forged stage actors and keeps state and history atomic on failure",async()=>{
  const f=fixture();const c=db.insert(schema.customers).values({slug:"fixture",name:"Synthetic",data:{},stageId:1}).returning().get();
  await f.api.customer.updateStage({customerId:c.id,stageId:2,changedBy:f.member.id} as any);
  expect(db.select().from(schema.customerStageHistory).get()?.changedBy).toBe(f.owner.id);
  sqlite.exec("CREATE TEMP TRIGGER reject_stage BEFORE UPDATE OF stage_id ON customers BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  try {await expect(f.api.customer.updateStage({customerId:c.id,stageId:3})).rejects.toThrow();} finally {sqlite.exec("DROP TRIGGER reject_stage");}
  expect(db.select().from(schema.customerStageHistory).all()).toHaveLength(1);
  expect(db.select().from(schema.customers).get()?.stageId).toBe(2);
 });
 it("shares batch identity across entrypoints and invalidates it on project, model and source changes",async()=>{
  const f=fixture(),input={projectId:f.project.id,sourceDocumentIds:[f.source.id]};
  const first=await f.api.projectMemory.requestAiAnalysis(input);
  expect((await f.api.projectMemory.requestProjectOrganize({...input,expectedMemoryRevision:0})).id).toBe(first.id);
  expect((await f.api.projectMemory.requestAiAnalysis(input)).id).toBe(first.id);
  expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);
  db.update(schema.projects).set({memoryRevision:1}).where(eq(schema.projects.id,f.project.id)).run();
  const revised=await f.api.projectMemory.requestAiAnalysis(input);expect(revised.id).not.toBe(first.id);
  const original=LLM_CONFIG.model;LLM_CONFIG.model="different-fixture-model";
  try {expect((await f.api.projectMemory.requestAiAnalysis(input)).id).not.toBe(revised.id);} finally {LLM_CONFIG.model=original;}
  db.update(schema.sourceDocuments).set({version:1,contentText:"Changed synthetic evidence"}).where(eq(schema.sourceDocuments.id,f.source.id)).run();
  expect((await f.api.projectMemory.requestAiAnalysis(input)).id).not.toBe(revised.id);
 });
});
