import fs from "node:fs";
import path from "node:path";
import { assertTestEnvironment } from "./environment";

const safe=assertTestEnvironment(process.env,process.cwd());
const input=JSON.parse(process.argv[2]) as {
  operation:string; id?:number; token?:string; value?:number; text?:string;
  pauseTable?:string; pauseTransaction?:boolean; releasePath?:string;
  userId?:number; procedure?:string; payload?:Record<string,unknown>;
  crashStage?:"before_effect"|"uncommitted"|"after_effect"; now?:string;
};
const [{getDb,getSqliteClient},jobs,outbox,worker]=await Promise.all([
  import("../../api/queries/connection"),import("../../api/services/backgroundJobs"),
  import("../../api/services/domainOutbox"),import("../../api/services/workspaceWorker"),
]);
const db=getDb(),sqlite=getSqliteClient();
const send=(kind:string,value:unknown=null)=>process.send?.({kind,value});
let paused=false;
function pause() {
  if(paused)return;paused=true;
  const release=path.resolve(input.releasePath ?? "");
  if(!release.startsWith(safe.root+path.sep))throw Error("Barrier outside fixture root");
  send("paused");
  const deadline=Date.now()+15_000;
  while(!fs.existsSync(release)) {
    if(Date.now()>deadline)throw Error("Fixture barrier timed out");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
  }
}
// Scheduling hooks only: the real database statements and services still run.
// Pause after the SELECT has returned so competing processes share the old view.
if(input.pauseTable) {
  if(!["background_jobs","domain_outbox"].includes(input.pauseTable))throw Error("Unsupported read barrier");
  const prepare=sqlite.prepare.bind(sqlite);
  Object.defineProperty(sqlite,"prepare",{value:(sql:string)=>{
    const statement=prepare(sql);
    if(sql.includes(`from "${input.pauseTable}"`))for(const method of ["get","all"] as const) {
      const original=statement[method];
      Object.defineProperty(statement,method,{value:(...args:unknown[])=>{
        const result=Reflect.apply(original,statement,args);pause();return result;
      }});
    }
    return statement;
  }});
}
if(input.pauseTransaction) {
  const transaction=db.transaction.bind(db);
  Object.defineProperty(db,"transaction",{value:(...args:unknown[])=>{pause();return Reflect.apply(transaction,db,args);}});
}
async function hold(stage:string) {
  send("stage",stage);
  // An IPC listener keeps the crash fixture alive until its owner terminates it.
  process.on("message",()=>undefined);
  await new Promise<never>(()=>undefined);
}
async function effect(key:string) {
  if(input.crashStage==="before_effect")await hold("before_effect");
  if(input.crashStage==="uncommitted")sqlite.exec("BEGIN IMMEDIATE");
  sqlite.prepare("INSERT OR IGNORE INTO fixture_effects(business_key) VALUES (?)").run(key);
  if(input.crashStage==="uncommitted")await hold("uncommitted");
  if(input.crashStage==="after_effect")await hold("after_effect");
}
async function execute():Promise<unknown> {
  const id=input.id ?? 1,token=input.token ?? "fixture-stale-token";
  switch(input.operation) {
    case "restore_read": {
      const [{createApp},{issueAccessToken},{createTRPCProxyClient,httpBatchLink},{default:superjson},{createHash}]=await Promise.all([
        import("../../api/app"),import("../../api/services/authToken"),import("@trpc/client"),import("superjson"),import("node:crypto"),
      ]);
      const app=createApp();
      const token=await issueAccessToken(1,0);
      const request=async(id:number,sourceId=1)=>app.fetch(new Request(`http://fixture.invalid/api/project-files/${sourceId}/download`,{headers:{Authorization:`Bearer ${await issueAccessToken(id,0)}`}}));
      const owner=await request(1),viewer=await request(2),disabled=await request(3),archived=await request(1,2);
      const client=(jwt:string)=>createTRPCProxyClient<import("../../api/router").AppRouter>({links:[httpBatchLink({url:"http://fixture.invalid/api/trpc",transformer:superjson,headers:{Authorization:`Bearer ${jwt}`},fetch:async(url,init)=>app.fetch(new Request(String(url),init))})]});
      const ownerApi=client(token),viewerApi=client(await issueAccessToken(2,0));
      const overview=await ownerApi.project.getOverview.query({projectId:1}),sources=await viewerApi.projectMemory.listSources.query({projectId:1}),requirements=await ownerApi.requirement.list.query({projectId:1});
      return {ownerStatus:owner.status,ownerSha256:createHash("sha256").update(new Uint8Array(await owner.arrayBuffer())).digest("hex"),viewerStatus:viewer.status,disabledStatus:disabled.status,archivedStatus:archived.status,sourceCount:sources.items.length,viewerRawRedacted:!sources.canReadRaw&&sources.items.every(s=>!s.contentText&&!s.storageKey),projectVersion:overview.project.version,memoryRevision:overview.project.memoryRevision,requirementCount:requirements.length};
    }
    case "claim_job": return jobs.claimNextJob(["fixture_job"]);
    case "claim_outbox": return outbox.claimNextOutbox(["fixture_event"]);
    case "enqueue_job": return jobs.enqueueBackgroundJob({jobType:"fixture_job",businessKey:"fixture-dedup",payload:{synthetic:true}});
    case "enqueue_outbox": return db.transaction(tx=>outbox.enqueueDomainEvent(tx,{eventType:"fixture_event",aggregateType:"fixture",aggregateId:1,aggregateVersion:1,payload:{synthetic:true}}));
    case "progress": return jobs.updateJobProgress(id,token,input.value ?? 40,input.text ?? "fixture_progress");
    case "complete_job": return jobs.completeJob(id,token,{synthetic:true});
    case "complete_outbox": return outbox.completeOutbox(id,token);
    case "fail_job": return jobs.failJob(id,token,input.text ?? "fixture failure");
    case "fail_outbox": return outbox.failOutbox(id,token,input.text ?? "fixture failure");
    case "retry_job": return jobs.retryFailedJob(id);
    case "retry_outbox": return outbox.retryFailedOutbox(id);
    case "recover_job": return jobs.recoverStaleJobs(input.now?new Date(input.now):undefined);
    case "recover_outbox": return outbox.recoverStaleOutbox(input.now?new Date(input.now):undefined);
    case "recover_workspace": return worker.recoverWorkspaceWork();
    case "drain": {
      const recovery=await worker.recoverWorkspaceWork();
      const events=await worker.processOutboxBatch({fixture_event:async event=>effect(event.uniqueKey)});
      const tasks=await worker.processJobBatch({fixture_job:async(job,progress)=>{
        await progress(37,"fixture executing");await effect(job.businessKey);return {synthetic:true};
      }});
      return {recovery,events,tasks};
    }
    case "throw_handlers": return {
      events:await worker.processOutboxBatch({fixture_event:async()=>{throw Error("fixture handler failure");}}),
      tasks:await worker.processJobBatch({fixture_job:async()=>{throw Error("fixture handler failure");}}),
    };
    case "empty_handlers": return {events:await worker.processOutboxBatch({}),tasks:await worker.processJobBatch({})};
    case "scheduler": {
      const nativeInterval=globalThis.setInterval;let ticks=0,entered=0;
      Object.defineProperty(globalThis,"setInterval",{value:(callback:()=>void,ms:number)=>nativeInterval(()=>{if(++ticks===3)send("ticks");callback();},ms)});
      const stop=worker.startWorkspaceWorker({intervalMs:10,jobHandlers:{fixture_job:async(job,progress)=>{
        await progress(20,"scheduler fixture");
        if(++entered===1) {
          send("stage","scheduler_busy");
          await new Promise<void>(resolve=>{
            const gate=nativeInterval(()=>{if(fs.existsSync(input.releasePath!)){clearInterval(gate);resolve();}},5);
          });
        }
        await effect(job.businessKey);return {synthetic:true};
      }}});
      Object.defineProperty(globalThis,"setInterval",{value:nativeInterval});
      await new Promise<void>(resolve=>{
        const monitor=nativeInterval(()=>{
          const count=sqlite.prepare("SELECT count(*) AS n FROM background_jobs WHERE status='done'").get() as {n:number};
          if(count.n===2){clearInterval(monitor);stop();resolve();}
        },10);
      });
      return {ticks,entered};
    }
    case "scheduler_recovery": {
      const stop=worker.startWorkspaceWorker({intervalMs:10,jobHandlers:{fixture_job:async job=>{await effect(job.businessKey);return {restarted:true};}}});
      send("stage","scheduler_started");
      await new Promise<void>(resolve=>{
        const monitor=setInterval(()=>{
          const row=sqlite.prepare("SELECT status FROM background_jobs WHERE id=1").get() as {status:string};
          if(row.status==="done"){clearInterval(monitor);stop();resolve();}
        },10);
      });
      return {completed:true};
    }
    case "http": {
      const [{createApp},{issueAccessToken},{createTRPCProxyClient,httpBatchLink},{default:superjson}]=await Promise.all([
        import("../../api/app"),import("../../api/services/authToken"),import("@trpc/client"),import("superjson"),
      ]);
      const app=createApp();
      const jwt=await issueAccessToken(input.userId ?? 1,0);
      const client=createTRPCProxyClient<import("../../api/router").AppRouter>({links:[httpBatchLink({url:"http://fixture.invalid/api/trpc",transformer:superjson,headers:{Authorization:`Bearer ${jwt}`},fetch:async(url,init)=>app.fetch(new Request(String(url),init))})]});
      if(input.procedure==="create_source")return client.projectMemory.createTextSource.mutate(input.payload as Parameters<typeof client.projectMemory.createTextSource.mutate>[0]);
      if(input.procedure==="update_requirement")return client.requirement.update.mutate(input.payload as Parameters<typeof client.requirement.update.mutate>[0]);
      if(input.procedure==="project_update")return client.project.update.mutate(input.payload as Parameters<typeof client.project.update.mutate>[0]);
      if(input.procedure==="accept_candidate")return client.projectMemory.acceptAiCandidate.mutate(input.payload as Parameters<typeof client.projectMemory.acceptAiCandidate.mutate>[0]);
      throw Error("Unsupported HTTP fixture procedure");
    }
    default:throw Error("Unsupported fixture operation");
  }
}
send("ready");
await new Promise<void>(resolve=>process.once("message",()=>resolve()));
try {send("result",{ok:true,value:await execute()});}
catch(error) {
  const e=error as {code?:string;message?:string;data?:{code?:string};cause?:{code?:string}};
  send("result",{ok:false,code:e.data?.code ?? e.cause?.code ?? e.code ?? "ERROR",message:e.message});
} finally {sqlite.close();process.disconnect?.();}
