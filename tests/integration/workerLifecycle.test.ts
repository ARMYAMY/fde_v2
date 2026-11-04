import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import {generateSQLiteDrizzleJson,generateSQLiteMigration} from "drizzle-kit/api";
import * as schema from "@db/schema";

// Only the connection is replaced with a real, private SQLite database. Queue
// services, transactions and Worker handlers execute their production code.
vi.mock("../../api/queries/connection",async importOriginal=>{
  const original=await importOriginal<typeof import("../../api/queries/connection")>();
  const {default:Database}=await import("better-sqlite3");
  const {drizzle}=await import("drizzle-orm/better-sqlite3");
  const sqlite=new Database(":memory:");sqlite.pragma("foreign_keys=ON");
  const db=drizzle(sqlite,{schema:await import("@db/schema")});
  return {...original,getDb:()=>db,getSqliteClient:()=>sqlite};
});
import {getDb,getSqliteClient} from "../../api/queries/connection";
import * as jobs from "../../api/services/backgroundJobs";
import * as events from "../../api/services/domainOutbox";
import * as worker from "../../api/services/workspaceWorker";
const db=getDb(),sqlite=getSqliteClient();
beforeAll(async()=>{
  for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema)))sqlite.exec(sql);
});
beforeEach(()=>{sqlite.exec("SAVEPOINT worker_fixture");vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-04T00:00:00Z"));});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();sqlite.exec("ROLLBACK TO worker_fixture; RELEASE worker_fixture");});
afterAll(()=>sqlite.close());
async function seed(maxAttempts=2) {
  await jobs.enqueueBackgroundJob({jobType:"fixture",businessKey:"fixture-job",payload:{sourceId:123},maxAttempts});
  db.transaction(tx=>events.enqueueDomainEvent(tx,{eventType:"fixture",aggregateType:"fixture",aggregateId:1,aggregateVersion:1,payload:{sourceId:123}}));
  sqlite.prepare("UPDATE domain_outbox SET max_attempts=?").run(maxAttempts);
}
const rows=()=>({job:db.select().from(schema.backgroundJobs).get()!,event:db.select().from(schema.domainOutbox).get()!});

describe("durable queue lifecycle and Worker dispatch",()=>{
  it("stops deterministic input failures immediately, preserving failed history and token fencing",async()=>{
    await seed(5);
    expect(await worker.processJobBatch({fixture:async()=>{throw new jobs.NonRetryableJobError("Replace the invalid file");}})).toEqual({processed:0,failed:1});
    expect(rows().job).toMatchObject({status:"failed",attempts:1,maxAttempts:5,lastError:"Replace the invalid file",completedAt:new Date()});
    vi.advanceTimersByTime(60_000);
    expect(await worker.processJobBatch({fixture:async()=>({unexpected:true})})).toEqual({processed:0,failed:0});
    expect(await jobs.retryFailedJob(rows().job.id)).toBe(true);
    const next=(await jobs.claimNextJob(["fixture"]))!;
    expect(await jobs.failJob(next.id,"old-token",new jobs.NonRetryableJobError("late"))).toBe(false);
    expect(rows().job.status).toBe("running");
    expect(await jobs.completeJob(next.id,next.runToken,{fixed:true})).toBe(true);
  });
  it("supports default scheduling without consuming unknown work and dispatches configured outbox handlers",async()=>{
    await seed();
    const idle=worker.startWorkspaceWorker();
    try {await vi.advanceTimersByTimeAsync(5000);expect(rows().job.status).toBe("pending");expect(rows().event.status).toBe("pending");}
    finally {idle();}
    const configured=worker.startWorkspaceWorker({outboxHandlers:{fixture:async()=>undefined}});
    try {await vi.advanceTimersByTimeAsync(0);expect(rows().event.status).toBe("done");expect(rows().job.status).toBe("pending");}
    finally {configured();}
  });
  it("does not count a result as completed after a handler loses its execution ownership",async()=>{
    await seed();
    expect(await worker.processJobBatch({fixture:async job=>{await jobs.failJob(job.id,job.runToken,"lease released");return {late:true};}})).toEqual({processed:0,failed:0});
    expect(await worker.processOutboxBatch({fixture:async event=>{await events.failOutbox(event.id,event.runToken,"lease released");}})).toEqual({processed:0,failed:0});
    expect(rows().job).toMatchObject({status:"pending",resultJson:null,runToken:null});expect(rows().event.status).toBe("pending");
  });
  it("recovers expired legacy leases with missing tokens without touching a fresh lease",async()=>{
    await seed();
    sqlite.exec("UPDATE background_jobs SET status='running',locked_at=0,run_token=NULL; UPDATE domain_outbox SET status='processing',locked_at=0,run_token=NULL");
    expect(await worker.recoverWorkspaceWork()).toEqual({jobs:{recovered:1,failed:0},outbox:{recovered:1,failed:0}});
    const claimed=(await jobs.claimNextJob())!;
    expect(claimed.runToken).toBeTruthy();expect(await jobs.recoverStaleJobs()).toEqual({recovered:0,failed:0});
  });
  it("keeps polling recovery after startup and stops future polls when requested",async()=>{
    await seed();await jobs.claimNextJob();
    let executions=0;
    const stop=worker.startWorkspaceWorker({intervalMs:25,jobHandlers:{fixture:async()=>{executions++;return {recovered:true};}}});
    try {
      await vi.advanceTimersByTimeAsync(25);expect(executions).toBe(0);
      sqlite.exec("UPDATE background_jobs SET locked_at=0");
      await vi.advanceTimersByTimeAsync(25);expect(executions).toBe(1);expect(rows().job.status).toBe("done");
      stop();await vi.advanceTimersByTimeAsync(100);expect(executions).toBe(1);
    } finally {stop();}
  });
  it("survives one infrastructure polling error without logging SQL or abandoning pending work",async()=>{
    await seed();
    vi.spyOn(sqlite,"prepare").mockImplementationOnce(()=>{throw Error("private fixture SQL payload");});
    const log=vi.spyOn(console,"error").mockImplementation(()=>undefined);
    const stop=worker.startWorkspaceWorker({intervalMs:25,jobHandlers:{fixture:async()=>({verified:true})}});
    try {
      await vi.advanceTimersByTimeAsync(0);expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture SQL payload");
      await vi.advanceTimersByTimeAsync(25);expect(rows().job.status).toBe("done");
    } finally {stop();}
  });
  it("keeps each business key idempotent and ignores unregistered job types",async()=>{
    await seed();await seed();expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(1);expect(db.select().from(schema.domainOutbox).all()).toHaveLength(1);
    expect(await jobs.claimNextJob(["unknown"])).toBeNull();expect(await events.claimNextOutbox(["unknown"])).toBeNull();
    expect(await worker.processJobBatch({})).toEqual({processed:0,failed:0});expect(await worker.processOutboxBatch({})).toEqual({processed:0,failed:0});
    expect(rows().job.status).toBe("pending");expect(rows().event.status).toBe("pending");
  });
  it("bounds progress, renews the lease and rejects another execution token",async()=>{
    await seed();const job=(await jobs.claimNextJob())!;
    vi.advanceTimersByTime(1000);
    expect(await jobs.updateJobProgress(job.id,job.runToken,-2,"x".repeat(300))).toBe(true);
    expect(rows().job).toMatchObject({progress:0,step:"x".repeat(200),lockedAt:new Date()});
    expect(await jobs.updateJobProgress(job.id,job.runToken,101,"done-ish")).toBe(true);expect(rows().job.progress).toBe(100);
    expect(await jobs.updateJobProgress(job.id,"old-token",20,"forged")).toBe(false);expect(rows().job.progress).toBe(100);
  });
  it("completes once and cannot fail, retry or overwrite a completed result",async()=>{
    await seed();const job=(await jobs.claimNextJob())!,event=(await events.claimNextOutbox())!;
    expect(await jobs.completeJob(job.id,job.runToken,{sourceId:123})).toBe(true);expect(await events.completeOutbox(event.id,event.runToken)).toBe(true);
    expect(await jobs.completeJob(job.id,job.runToken,{sourceId:999})).toBe(false);expect(await events.completeOutbox(event.id,event.runToken)).toBe(false);
    expect(await jobs.failJob(job.id,job.runToken,"late failure")).toBe(false);expect(await events.failOutbox(event.id,event.runToken,"late failure")).toBe(false);
    expect(await jobs.retryFailedJob(job.id)).toBe(false);expect(await events.retryFailedOutbox(event.id)).toBe(false);
    expect(rows().job).toMatchObject({status:"done",progress:100,resultJson:{sourceId:123},runToken:null,lockedAt:null});
    expect(rows().event).toMatchObject({status:"done",runToken:null,lockedAt:null,processedAt:new Date()});
  });
  it("backs off after failure, caps retries, truncates errors and allows explicit retry only from failed",async()=>{
    await seed();
    const firstJob=(await jobs.claimNextJob())!,firstEvent=(await events.claimNextOutbox())!;
    await jobs.failJob(firstJob.id,firstJob.runToken,Error("failure"));await events.failOutbox(firstEvent.id,firstEvent.runToken,Error("failure"));
    expect(rows().job.availableAt).toEqual(new Date(Date.now()+5000));expect(rows().event.availableAt).toEqual(new Date(Date.now()+5000));
    expect(await jobs.claimNextJob()).toBeNull();expect(await events.claimNextOutbox()).toBeNull();
    vi.advanceTimersByTime(5000);
    const secondJob=(await jobs.claimNextJob())!,secondEvent=(await events.claimNextOutbox())!;
    await jobs.failJob(secondJob.id,secondJob.runToken,"e".repeat(3000));await events.failOutbox(secondEvent.id,secondEvent.runToken,"e".repeat(3000));
    expect(rows().job).toMatchObject({status:"failed",attempts:2,lastError:"e".repeat(2000),completedAt:new Date()});expect(rows().event.status).toBe("failed");
    expect(await worker.recoverWorkspaceWork()).toEqual({jobs:{recovered:0,failed:0},outbox:{recovered:0,failed:0}});
    expect(await jobs.retryFailedJob(secondJob.id)).toBe(true);expect(await events.retryFailedOutbox(secondEvent.id)).toBe(true);
    expect(rows().job).toMatchObject({status:"pending",attempts:0,lastError:null,completedAt:null,progress:0});expect(rows().event).toMatchObject({status:"pending",attempts:0,lastError:null});
  });
  it("recovers only expired running leases, failing exhausted rows without reviving completed work",async()=>{
    await seed();await jobs.claimNextJob();await events.claimNextOutbox();
    vi.advanceTimersByTime(events.OUTBOX_LOCK_TIMEOUT_MS);
    expect(await events.recoverStaleOutbox()).toEqual({recovered:0,failed:0});
    vi.advanceTimersByTime(1000);expect(await events.recoverStaleOutbox()).toEqual({recovered:1,failed:0});
    expect(await jobs.recoverStaleJobs()).toEqual({recovered:0,failed:0});
    vi.advanceTimersByTime(jobs.JOB_LOCK_TIMEOUT_MS);expect(await jobs.recoverStaleJobs()).toEqual({recovered:1,failed:0});
    await jobs.claimNextJob();await events.claimNextOutbox();
    vi.advanceTimersByTime(jobs.JOB_LOCK_TIMEOUT_MS+1000);
    expect(await worker.recoverWorkspaceWork()).toEqual({jobs:{recovered:0,failed:1},outbox:{recovered:0,failed:1}});
    expect(rows().job).toMatchObject({status:"failed",progress:0,runToken:null});expect(rows().event).toMatchObject({status:"failed",runToken:null});
  });
  it("dispatches real handlers and records results and errors through the queue services",async()=>{
    await seed();
    expect(await worker.processJobBatch({fixture:async(job,progress)=>{expect(job.payloadJson).toEqual({sourceId:123});expect(await progress(50,"half")).toBe(true);return {verified:true};}})).toEqual({processed:1,failed:0});
    expect(await worker.processOutboxBatch({fixture:async event=>{expect(event.payloadJson).toEqual({sourceId:123});throw Error("controlled handler error");}})).toEqual({processed:0,failed:1});
    expect(rows().job.resultJson).toEqual({verified:true});expect(rows().event).toMatchObject({status:"pending",lastError:"controlled handler error"});
    vi.advanceTimersByTime(5000);expect(await worker.processOutboxBatch({fixture:async()=>undefined})).toEqual({processed:1,failed:0});
    await jobs.enqueueBackgroundJob({jobType:"throwing",businessKey:"throwing",payload:{}});
    expect(await worker.processJobBatch({throwing:async()=>{throw "non-Error failure";}})).toEqual({processed:0,failed:1});
    expect(db.select().from(schema.backgroundJobs).all()[1].lastError).toBe("non-Error failure");
  });
});
