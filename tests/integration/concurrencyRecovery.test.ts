import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { build } from "esbuild";
import { generateSQLiteDrizzleJson,generateSQLiteMigration } from "drizzle-kit/api";
import { afterEach,beforeAll,describe,expect,it } from "vitest";
import * as schema from "@db/schema";
import {ProjectAiCandidateSchema} from "@contracts/projectMemoryAi";
import {candidateDedupeKey} from "../../api/services/projectMemoryAi";

const binary=path.join(process.env.FDE_TEST_ROOT!,"actors","actor.mjs");
let statements:string[];
type Result={ok:boolean;value?:unknown;code?:string;message?:string};
type Message={kind:string;value:unknown};
const children=new Set<ChildProcess>(),connections=new Set<Database.Database>();
beforeAll(async()=>{
  statements=await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema));
  await build({entryPoints:["tests/support/concurrentActor.ts"],outfile:binary,bundle:true,packages:"external",platform:"node",format:"esm",target:"node24",alias:{"@db":path.resolve("db"),"@contracts":path.resolve("contracts")}});
},30_000);
afterEach(async()=>{
  for(const child of [...children]) {
    if(child.exitCode===null && child.signalCode===null){const exit=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGKILL");await exit;}
  }
  for(const db of connections)db.close();connections.clear();
});
function fixture() {
  const runId=randomUUID(),root=path.resolve(".local/test-runs",runId);
  for(const dir of [root,path.join(root,"files"),path.join(root,"tmp"),path.join(root,"barriers")])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(root,"run.json"),JSON.stringify({runId,purpose:"fde-test-fixtures-only"}),{flag:"wx"});
  fs.writeFileSync(path.join(root,"test.env"),"# FDE fixture environment only",{flag:"wx"});
  const sqlite=new Database(path.join(root,"fixture.sqlite"));connections.add(sqlite);
  sqlite.pragma("journal_mode=WAL");sqlite.pragma("foreign_keys=ON");sqlite.pragma("busy_timeout=5000");
  for(const sql of statements)sqlite.exec(sql);
  sqlite.exec("CREATE TABLE fixture_effects (business_key TEXT PRIMARY KEY)");
  const db=drizzle(sqlite,{schema});
  db.insert(schema.users).values({id:1,username:"fixture-owner",passwordHash:"not-a-login-password",status:"approved"}).run();
  db.insert(schema.customerGroups).values({id:1,name:"Synthetic customer",normalizedName:"synthetic"}).run();
  db.insert(schema.projects).values({id:1,code:"FIXTURE-001",name:"Synthetic project",customerGroupId:1,ownerUserId:1}).run();
  db.insert(schema.projectMembers).values({projectId:1,userId:1,role:"owner",createdBy:1}).run();
  const env:NodeJS.ProcessEnv={
    PATH:"/usr/local/bin:/usr/bin:/bin",HOME:process.env.HOME,NODE_ENV:"test",APP_SECRET:"test-only-concurrent-fixture-explicit-secret-123456789",
    FDE_TEST_RUN_ID:runId,FDE_TEST_ROOT:root,DATABASE_PATH:path.join(root,"fixture.sqlite"),PROJECT_FILE_ROOT:path.join(root,"files"),DOTENV_CONFIG_PATH:path.join(root,"test.env"),
    TEMP:path.join(root,"tmp"),TMP:path.join(root,"tmp"),TMPDIR:path.join(root,"tmp"),
    LLM_MOCK:"1",LLM_BASE_URL:"http://127.0.0.1:1",GITHUB_API_BASE_URL:"http://127.0.0.1:1",
    VISIT_AI_ANALYSIS_ENABLED:"false",FEATURE_PROJECT_SPACE:"true",FEATURE_PROJECT_MEMORY_WRITE:"true",FEATURE_PROJECT_MEMORY_AI:"true",FEATURE_PROJECT_AI_ORGANIZER:"true",PROJECT_MEMORY_AI_AUDIENCE:"owners",
    FEATURE_PROJECT_MEMORY_WORKER:"false",FEATURE_PROJECT_GITHUB_SYNC:"false",FEATURE_PROJECT_MEMORY_SEARCH:"false",FEATURE_PROJECT_DOCUMENT_PARSE:"false",FEATURE_LEGACY_ASSIGNMENT:"false",
  };
  const read=(table:string)=>{if(!/^[a-z_]+$/.test(table))throw Error("Invalid fixture table");return sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as Record<string,unknown>[];};
  return {root,sqlite,db,env,read};
}
type Fixture=ReturnType<typeof fixture>;
function actor(f:Fixture,input:Record<string,unknown>) {
  const releasePath=path.join(f.root,"barriers",randomUUID());
  const child=fork(binary,[JSON.stringify({...input,releasePath})],{env:f.env,execArgv:[],stdio:["ignore","ignore","pipe","ipc"],serialization:"advanced"});
  children.add(child);child.once("exit",()=>children.delete(child));
  const messages:Message[]=[],watchers=new Set<()=>void>();let stderr="",exited=false;
  child.stderr!.on("data",data=>{stderr=(stderr+String(data)).slice(-8000);});
  child.on("message",message=>{messages.push(message as Message);for(const wake of watchers)wake();});
  child.once("exit",()=>{exited=true;for(const wake of watchers)wake();});
  function wait(kind:string):Promise<unknown> {
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{watchers.delete(wake);reject(Error(`Actor ${input.operation} timed out at ${kind}: ${stderr}`));},22_000);
      const wake=()=>{
        const item=messages.find(message=>message.kind===kind);
        if(item){clearTimeout(timer);watchers.delete(wake);resolve(item.value);}
        else if(exited){clearTimeout(timer);watchers.delete(wake);reject(Error(`Actor exited before ${kind}: ${stderr}`));}
      };
      watchers.add(wake);wake();
    });
  }
  return {child,wait,go:()=>child.send("go"),release:()=>fs.writeFileSync(releasePath,"go",{flag:"wx"}),result:()=>wait("result") as Promise<Result>};
}
async function invoke(f:Fixture,input:Record<string,unknown>) {
  const a=actor(f,input);await a.wait("ready");a.go();const result=await a.result();
  if(!result.ok)throw Error(`${result.code}: ${result.message}`);return result.value;
}
async function race(f:Fixture,left:Record<string,unknown>,right:Record<string,unknown>) {
  const pair=[actor(f,left),actor(f,right)];await Promise.all(pair.map(a=>a.wait("ready")));pair.forEach(a=>a.go());
  await Promise.all(pair.map(a=>a.wait("paused")));pair.forEach(a=>a.release());
  return Promise.all(pair.map(a=>a.result()));
}
function job(f:Fixture,extra:Partial<typeof schema.backgroundJobs.$inferInsert>={}) {
  return f.db.insert(schema.backgroundJobs).values({jobType:"fixture_job",businessKey:randomUUID(),payloadJson:{synthetic:true},...extra}).returning().get();
}
function event(f:Fixture,extra:Partial<typeof schema.domainOutbox.$inferInsert>={}) {
  return f.db.insert(schema.domainOutbox).values({eventType:"fixture_event",aggregateType:"fixture",aggregateId:1,aggregateVersion:1,uniqueKey:randomUUID(),payloadJson:{synthetic:true},...extra}).returning().get();
}

describe("separate-process SQLite contention",()=>{
  it.each(["job","outbox"])("deduplicates concurrent %s enqueue requests",async(kind)=>{
    const f=fixture(),pair=[actor(f,{operation:`enqueue_${kind}`}),actor(f,{operation:`enqueue_${kind}`})];
    await Promise.all(pair.map(a=>a.wait("ready")));pair.forEach(a=>a.go());
    const results=await Promise.all(pair.map(a=>a.result()));
    expect(results.every(result=>result.ok)).toBe(true);
    expect(results[0].value).toEqual(results[1].value);
    expect(f.read(kind==="job"?"background_jobs":"domain_outbox")).toHaveLength(1);
  },30_000);
  it.each(["job","outbox"])("only one %s claim succeeds when both processes selected the same row",async(kind)=>{
    const f=fixture();
    if (kind === "job") job(f); else event(f);
    const input={operation:kind==="job"?"claim_job":"claim_outbox",pauseTable:kind==="job"?"background_jobs":"domain_outbox"};
    const results=await race(f,input,input);
    expect(results.every(result=>result.ok)).toBe(true);
    expect(results.filter(result=>result.value!==null)).toHaveLength(1);
    const row=f.read(kind==="job"?"background_jobs":"domain_outbox")[0];
    expect(row.attempts).toBe(1);expect(row.run_token).toBeTruthy();
  },40_000);
  it.each(["create_source","update_requirement"])("rejects one simultaneous %s stale write and commits all side records once",async(procedure)=>{
    const f=fixture();
    f.db.insert(schema.requirements).values({id:1,projectId:1,code:"REQ-001",title:"Original fixture",createdBy:1}).run();
    const input=(title:string)=>({operation:"http",procedure,pauseTransaction:true,payload:procedure==="create_source"?{projectId:1,title,sourceType:"meeting",contentText:"Synthetic source",occurredAt:"2026-11-04T00:00:00Z",expectedProjectVersion:0}:{requirementId:1,title,expectedVersion:0,expectedProjectVersion:0}});
    const results=await race(f,input("First writer"),input("Second writer"));
    expect(results.filter(result=>result.ok)).toHaveLength(1);
    expect(results.find(result=>!result.ok)?.code).toBe("CONFLICT");
    for(const table of ["audit_logs","project_events","domain_outbox"])expect(f.read(table)).toHaveLength(1);
    expect(f.read("projects")[0]).toMatchObject({version:1,memory_revision:1});
    expect(f.read(procedure==="create_source"?"source_documents":"requirements")).toHaveLength(1);
  },40_000);
  it("commits exactly one concurrent project update with matching audit, access history and outbox",async()=>{
    const f=fixture();
    const input=(name:string,accessLevel:"restricted"|"confidential")=>({operation:"http",procedure:"project_update",pauseTransaction:true,payload:{projectId:1,expectedVersion:0,name,accessLevel}});
    const results=await race(f,input("First project writer","restricted"),input("Second project writer","confidential"));
    expect(results.filter(result=>result.ok)).toHaveLength(1);
    expect(results.find(result=>!result.ok)?.code).toBe("CONFLICT");
    const winner=results.find(result=>result.ok)!.value as {name:string;accessLevel:string;version:number};
    expect(winner.version).toBe(1);
    expect(f.read("projects")[0]).toMatchObject({name:winner.name,access_level:winner.accessLevel,version:1,memory_revision:1,summary_status:"stale"});
    for(const table of ["audit_logs","project_state_history","project_events","domain_outbox"])expect(f.read(table)).toHaveLength(1);
    const audit=f.read("audit_logs")[0],history=f.read("project_state_history")[0],event=f.read("project_events")[0],outbox=f.read("domain_outbox")[0];
    expect(audit).toMatchObject({actor_user_id:1,entity_type:"project",entity_id:1,action:"project.updated"});
    expect(JSON.parse(String(audit.before_json))).toMatchObject({name:"Synthetic project",version:0,accessLevel:"internal"});
    expect(JSON.parse(String(audit.after_json))).toMatchObject({name:winner.name,version:1,accessLevel:winner.accessLevel});
    expect(history).toMatchObject({project_id:1,change_type:"access_level_changed",changed_by:1});
    expect(JSON.parse(String(history.after_json))).toEqual({accessLevel:winner.accessLevel});
    expect(event).toMatchObject({project_id:1,action_type:"project.access_level_changed",unique_key:`project_state_history:${history.id}`});
    expect(outbox).toMatchObject({aggregate_id:1,aggregate_version:1,unique_key:"project:1:v1:project.updated"});
    expect(JSON.parse(String(outbox.payload_json))).toEqual({projectId:1,changedFields:["name","accessLevel"]});
    expect(f.read("project_members")).toHaveLength(1);
    expect(f.read("background_jobs")).toHaveLength(0);
  },40_000);
  it("accepts the same AI candidate once across processes without duplicating facts, evidence or summary jobs",async()=>{
    const f=fixture(),quote="合成会议原文：缺失信息必须留空。";
    const source=f.db.insert(schema.sourceDocuments).values({projectId:1,customerGroupId:1,sourceType:"meeting",title:"Synthetic evidence",contentText:quote,occurredAt:new Date(),createdBy:1}).returning().get();
    f.db.insert(schema.sourceDocumentExtractions).values({sourceDocumentId:source.id,status:"ready",parserType:"text",parserVersion:"fixture",contentText:quote}).run();
    const run=f.db.insert(schema.projectAiRuns).values({projectId:1,sourceScopeJson:[source.id],model:"fixture-no-model-call",promptVersion:"fixture",inputHash:"fixture",status:"done",createdBy:1}).returning().get();
    const payload=ProjectAiCandidateSchema.parse({type:"requirement",version:1,sourceDocumentId:source.id,evidenceQuote:quote,evidenceLocator:{kind:"text",start:0,end:quote.length},title:"Concurrent candidate",customerStatement:quote,businessValue:null,priority:"medium"});
    const candidate=f.db.insert(schema.projectAiCandidates).values({projectId:1,aiRunId:run.id,candidateType:payload.type,payloadJson:{...payload},sourceDocumentId:source.id,evidenceQuote:quote,evidenceLocatorJson:{...payload.evidenceLocator},dedupeKey:candidateDedupeKey(1,payload)}).returning().get();
    const input={operation:"http",procedure:"accept_candidate",pauseTransaction:true,payload:{candidateId:candidate.id,expectedVersion:0,targetMode:"confirm"}};
    const results=await race(f,input,input);
    expect(results.filter(result=>result.ok)).toHaveLength(1);
    expect(["CONFLICT","BAD_REQUEST"]).toContain(results.find(result=>!result.ok)?.code);
    for(const table of ["requirements","evidence_links","audit_logs","project_events","domain_outbox","background_jobs"])expect(f.read(table)).toHaveLength(1);
    expect(f.read("project_ai_candidates")[0]).toMatchObject({status:"accepted",version:1});
    expect(f.read("projects")[0]).toMatchObject({version:1,memory_revision:1});
  },40_000);
  it.each(["job","outbox"])("an old recovery scan cannot steal a newly claimed %s lease",async(kind)=>{
    const f=fixture(),table=kind==="job"?"background_jobs":"domain_outbox";
    const old=new Date(Date.now()-30*60_000);
    if (kind === "job") job(f,{status:"running",runToken:"old-fixture-lease",lockedAt:old,attempts:1});
    else event(f,{status:"processing",runToken:"old-fixture-lease",lockedAt:old,attempts:1});
    const recovery=actor(f,{operation:`recover_${kind}`,pauseTable:table});await recovery.wait("ready");recovery.go();await recovery.wait("paused");
    await invoke(f,{operation:`recover_${kind}`});const claimed=await invoke(f,{operation:`claim_${kind}`}) as {runToken:string};
    recovery.release();const result=await recovery.result();expect(result.ok).toBe(true);expect(result.value).toEqual({recovered:0,failed:0});
    expect(f.read(table)[0]).toMatchObject({run_token:claimed.runToken,attempts:2,status:kind==="job"?"running":"processing"});
  },40_000);
  it("a recovery scan cannot invalidate a fresh heartbeat",async()=>{
    const f=fixture();job(f,{status:"running",runToken:"heartbeat-fixture",lockedAt:new Date(Date.now()-30*60_000),attempts:1});
    const recovery=actor(f,{operation:"recover_job",pauseTable:"background_jobs"});await recovery.wait("ready");recovery.go();await recovery.wait("paused");
    expect(await invoke(f,{operation:"progress",token:"heartbeat-fixture",value:61})).toBe(true);
    recovery.release();expect((await recovery.result()).value).toEqual({recovered:0,failed:0});
    expect(f.read("background_jobs")[0]).toMatchObject({status:"running",progress:61,run_token:"heartbeat-fixture"});
  },40_000);
});

describe("real process termination and restart",()=>{
  it("a restarted scheduler automatically recovers a lease that expires after startup",async()=>{
    const f=fixture();job(f,{status:"running",runToken:"orphaned-before-restart",lockedAt:new Date(),attempts:1});
    const restarted=actor(f,{operation:"scheduler_recovery"});await restarted.wait("ready");restarted.go();await restarted.wait("stage");
    expect(f.read("background_jobs")[0].status).toBe("running");
    f.sqlite.prepare("UPDATE background_jobs SET locked_at=?").run(Math.floor(Date.now()/1000)-1800);
    expect((await restarted.result()).value).toEqual({completed:true});
    expect(f.read("background_jobs")[0]).toMatchObject({status:"done",attempts:2,run_token:null});
    expect(f.read("fixture_effects")).toHaveLength(1);
  },30_000);
  it("the real scheduler does not overlap ticks while a handler is still running",async()=>{
    const f=fixture();job(f);job(f);
    const a=actor(f,{operation:"scheduler"});await a.wait("ready");a.go();await a.wait("stage");await a.wait("ticks");
    expect(f.read("background_jobs").filter(row=>row.status==="running")).toHaveLength(1);
    expect(f.read("background_jobs").filter(row=>row.status==="pending")).toHaveLength(1);
    a.release();expect((await a.result()).value).toMatchObject({entered:2});
    expect(f.read("fixture_effects")).toHaveLength(2);
  },30_000);
  it.each(["before_effect","uncommitted","after_effect"] as const)("recovers after SIGKILL at %s without losing input or duplicating the fixture effect",async(crashStage)=>{
    const f=fixture();job(f);
    const crashed=actor(f,{operation:"drain",crashStage});await crashed.wait("ready");crashed.go();await crashed.wait("stage");
    const exited=new Promise(resolve=>crashed.child.once("exit",resolve));crashed.child.kill("SIGKILL");await exited;
    expect(f.read("background_jobs")[0]).toMatchObject({status:"running",progress:37,attempts:1});
    expect(f.read("fixture_effects")).toHaveLength(crashStage==="after_effect"?1:0);
    const recovery=await invoke(f,{operation:"recover_workspace"}) as {jobs:{recovered:number}};
    expect(recovery.jobs.recovered).toBe(0); // A restart must respect a live lease.
    f.sqlite.prepare("UPDATE background_jobs SET locked_at=?").run(Math.floor(Date.now()/1000)-1800);
    await invoke(f,{operation:"drain"});
    expect(f.read("background_jobs")[0]).toMatchObject({status:"done",progress:100,attempts:2,run_token:null,payload_json:JSON.stringify({synthetic:true})});
    expect(f.read("fixture_effects")).toHaveLength(1);
    await invoke(f,{operation:"drain"});expect(f.read("fixture_effects")).toHaveLength(1);
    expect(f.sqlite.pragma("quick_check",{simple:true})).toBe("ok");expect(f.sqlite.pragma("foreign_key_check")).toEqual([]);
  },40_000);
  it("revokes stale job/outbox tokens after restart and respects the attempt limit",async()=>{
    const f=fixture(),old=new Date(Date.now()-1800_000);
    job(f,{status:"running",runToken:"stale-job",lockedAt:old,attempts:1});
    event(f,{status:"processing",runToken:"stale-event",lockedAt:old,attempts:1});
    const exhausted=job(f,{status:"running",runToken:"exhausted",lockedAt:old,attempts:2,maxAttempts:2});
    const recovered=await invoke(f,{operation:"recover_workspace"});
    expect(recovered).toEqual({outbox:{recovered:1,failed:0},jobs:{recovered:1,failed:1}});
    const claimedJob=await invoke(f,{operation:"claim_job"}) as {runToken:string};
    const claimedEvent=await invoke(f,{operation:"claim_outbox"}) as {runToken:string};
    expect(claimedJob.runToken).not.toBe("stale-job");expect(claimedEvent.runToken).not.toBe("stale-event");
    for(const operation of ["progress","complete_job","fail_job"])expect(await invoke(f,{operation,token:"stale-job"})).toBe(false);
    for(const operation of ["complete_outbox","fail_outbox"])expect(await invoke(f,{operation,token:"stale-event"})).toBe(false);
    expect(f.read("background_jobs").find(row=>row.id===exhausted.id)?.status).toBe("failed");
    expect(await invoke(f,{operation:"retry_job",id:exhausted.id})).toBe(true);
    expect(await invoke(f,{operation:"retry_job",id:exhausted.id})).toBe(false);
    expect(await invoke(f,{operation:"complete_job",token:claimedJob.runToken})).toBe(true);
    expect(await invoke(f,{operation:"complete_outbox",token:claimedEvent.runToken})).toBe(true);
  },40_000);
  it("persists handler failure, waits for retry time and resumes in a new process",async()=>{
    const f=fixture();job(f);event(f);
    expect(await invoke(f,{operation:"empty_handlers"})).toEqual({events:{processed:0,failed:0},tasks:{processed:0,failed:0}});
    expect(await invoke(f,{operation:"throw_handlers"})).toEqual({events:{processed:0,failed:1},tasks:{processed:0,failed:1}});
    for(const table of ["background_jobs","domain_outbox"])expect(f.read(table)[0]).toMatchObject({status:"pending",attempts:1,run_token:null,last_error:"fixture handler failure"});
    expect(await invoke(f,{operation:"claim_job"})).toBeNull();expect(await invoke(f,{operation:"claim_outbox"})).toBeNull();
    for(const table of ["background_jobs","domain_outbox"])f.sqlite.exec(`UPDATE ${table} SET available_at=0`);
    await invoke(f,{operation:"drain"});
    expect(f.read("background_jobs")[0].status).toBe("done");expect(f.read("domain_outbox")[0].status).toBe("done");expect(f.read("fixture_effects")).toHaveLength(2);
  },40_000);
});
