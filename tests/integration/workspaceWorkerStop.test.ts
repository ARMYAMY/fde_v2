import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

// Replace only the connection. Queue claiming, fencing, persistence and Worker
// dispatch use production implementations with a private, synthetic SQLite DB.
vi.mock("../../api/queries/connection", async importOriginal => {
  const original = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys=ON");
  const db = drizzle(sqlite, { schema: await import("@db/schema") });
  return { ...original, getDb: () => db, getSqliteClient: () => sqlite };
});
import { getDb, getSqliteClient } from "../../api/queries/connection";
import * as jobs from "../../api/services/backgroundJobs";
import * as outbox from "../../api/services/domainOutbox";
import { startWorkspaceWorker } from "../../api/services/workspaceWorker";

const db = getDb(), sqlite = getSqliteClient();
const JOB = "stop_fixture_job", EVENT = "stop_fixture_event";
const stoppers = new Set<() => unknown>();
let releases: Array<() => void> = [];

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
});
beforeEach(() => {
  sqlite.exec("SAVEPOINT worker_stop_fixture");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T00:00:00Z"));
  releases = [];
});
afterEach(async () => {
  // Always unblock our own handlers, including after a regression assertion
  // fails. Keep the fixture alive until even the old implementation has settled.
  for (const release of releases) release();
  for (const stop of stoppers) stop();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.allSettled([...stoppers].map(stop => Promise.resolve(stop())));
  stoppers.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  sqlite.exec("ROLLBACK TO worker_stop_fixture; RELEASE worker_stop_fixture");
});
afterAll(() => sqlite.close());

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  releases.push(release);
  return { promise, release };
}
function start(input: Parameters<typeof startWorkspaceWorker>[0]) {
  const stop = startWorkspaceWorker({ ...input, intervalMs: 25 });
  stoppers.add(stop);
  return stop;
}
async function seedJobs() {
  const first = await jobs.enqueueBackgroundJob({ jobType: JOB, businessKey: "stop-job-1", payload: { synthetic: 1 } });
  const second = await jobs.enqueueBackgroundJob({ jobType: JOB, businessKey: "stop-job-2", payload: { synthetic: 2 } });
  return { first, second };
}
function seedEvents() {
  db.transaction(tx => {
    for (const id of [1, 2]) outbox.enqueueDomainEvent(tx, {
      eventType: EVENT, aggregateType: "fixture", aggregateId: id,
      aggregateVersion: 1, payload: { synthetic: id },
    });
  });
}
const jobRows = () => db.select().from(schema.backgroundJobs).orderBy(schema.backgroundJobs.id).all();
const eventRows = () => db.select().from(schema.domainOutbox).orderBy(schema.domainOutbox.id).all();

describe("Workspace Worker stop admission and drain", () => {
  it("waits for the current job, leaves the next job unclaimed, and resumes it once in a new instance", async () => {
    const { first, second } = await seedJobs();
    const block = gate(), calls: number[] = [];
    const stop = start({ jobHandlers: { [JOB]: async job => {
      calls.push(job.id);
      if (job.id === first.id) await block.promise;
      return { completedId: job.id };
    } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([first.id]);
    expect(jobRows()[0]).toMatchObject({ status: "running", attempts: 1 });
    const token = jobRows()[0].runToken;
    expect(token).toBeTruthy();
    const completion = stop();
    expect(stop()).toBe(completion);
    let drained = false;
    const waiting = Promise.resolve(completion).then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(drained).toBe(false);
    expect(calls).toEqual([first.id]);
    expect(jobRows()[0]).toMatchObject({ status: "running", runToken: token, attempts: 1 });
    block.release();
    await vi.advanceTimersByTimeAsync(0);
    await waiting;
    expect(jobRows()[0]).toMatchObject({ status: "done", resultJson: { completedId: first.id }, runToken: null, attempts: 1 });
    expect(jobRows()[1]).toMatchObject({ id: second.id, status: "pending", attempts: 0, runToken: null });
    const nextStop = start({ jobHandlers: { [JOB]: async job => { calls.push(job.id); return { completedId: job.id }; } } });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve(nextStop());
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([first.id, second.id]);
    expect(jobRows().map(row => ({ status: row.status, attempts: row.attempts }))).toEqual([
      { status: "done", attempts: 1 }, { status: "done", attempts: 1 },
    ]);
  });

  it("finishes the active outbox event without claiming a second event or starting the Job phase", async () => {
    await seedJobs();
    seedEvents();
    const block = gate(), events: number[] = [], jobCalls: number[] = [];
    const stop = start({ outboxHandlers: { [EVENT]: async event => {
      events.push(event.id);
      if (events.length === 1) await block.promise;
    } }, jobHandlers: { [JOB]: async job => { jobCalls.push(job.id); return {}; } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toHaveLength(1);
    const token = eventRows()[0].runToken;
    expect(token).toBeTruthy();
    let drained = false;
    const waiting = Promise.resolve(stop()).then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(drained).toBe(false);
    expect(eventRows()[0]).toMatchObject({ status: "processing", runToken: token, attempts: 1 });
    block.release();
    await vi.advanceTimersByTimeAsync(0);
    await waiting;
    expect(eventRows()[0]).toMatchObject({ status: "done", runToken: null, attempts: 1 });
    expect(eventRows()[1]).toMatchObject({ status: "pending", runToken: null, attempts: 0 });
    expect(events).toHaveLength(1);
    expect(jobCalls).toEqual([]);
    expect(jobRows().map(row => row.attempts)).toEqual([0, 0]);
  });

  it("persists the current handler failure before drain resolves and preserves the next job", async () => {
    const { first, second } = await seedJobs();
    const block = gate(), calls: number[] = [];
    const stop = start({ jobHandlers: { [JOB]: async job => {
      calls.push(job.id);
      if (job.id === first.id) {
        await block.promise;
        throw new jobs.NonRetryableJobError("synthetic terminal input failure");
      }
      return {};
    } } });
    await vi.advanceTimersByTimeAsync(0);
    let drained = false;
    const waiting = Promise.resolve(stop()).then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
    block.release();
    await vi.advanceTimersByTimeAsync(0);
    await waiting;
    expect(calls).toEqual([first.id]);
    expect(jobRows()[0]).toMatchObject({ status: "failed", attempts: 1, runToken: null, lastError: "synthetic terminal input failure" });
    expect(jobRows()[1]).toMatchObject({ id: second.id, status: "pending", attempts: 0, runToken: null });
  });

  it("immediate stop prevents dispatch after the already-started recovery poll completes", async () => {
    await seedJobs();
    seedEvents();
    const calls: number[] = [];
    const stop = start({ jobHandlers: { [JOB]: async job => { calls.push(job.id); return {}; } },
      outboxHandlers: { [EVENT]: async event => { calls.push(event.id); } } });
    await Promise.resolve(stop());
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([]);
    expect(jobRows().map(row => ({ status: row.status, attempts: row.attempts }))).toEqual([
      { status: "pending", attempts: 0 }, { status: "pending", attempts: 0 },
    ]);
    expect(eventRows().map(row => row.attempts)).toEqual([0, 0]);
  });

  it("stopping one instance preserves its lease and does not pause another instance", async () => {
    const { first, second } = await seedJobs();
    const block = gate(), firstCalls: number[] = [], otherCalls: number[] = [];
    const stop = start({ jobHandlers: { [JOB]: async job => {
      firstCalls.push(job.id);
      await block.promise;
      return { owner: "first" };
    } } });
    await vi.advanceTimersByTimeAsync(0);
    const token = jobRows()[0].runToken;
    const waiting = Promise.resolve(stop());
    const otherStop = start({ jobHandlers: { [JOB]: async job => { otherCalls.push(job.id); return { owner: "other" }; } } });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve(otherStop());
    expect(otherCalls).toEqual([second.id]);
    expect(jobRows()[0]).toMatchObject({ id: first.id, status: "running", runToken: token, attempts: 1 });
    block.release();
    await vi.advanceTimersByTimeAsync(0);
    await waiting;
    expect(firstCalls).toEqual([first.id]);
    expect(jobRows()[0]).toMatchObject({ status: "done", resultJson: { owner: "first" }, attempts: 1 });
    expect(jobRows()[1]).toMatchObject({ status: "done", resultJson: { owner: "other" }, attempts: 1 });
  });

  it("reports a fixed drain error after an infrastructure failure, without leaking its payload or claiming work", async () => {
    await seedJobs();
    vi.spyOn(sqlite, "prepare").mockImplementationOnce(() => { throw Error("synthetic private SQL payload"); });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const calls: number[] = [];
    const stop = start({ jobHandlers: { [JOB]: async job => { calls.push(job.id); return {}; } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic private SQL payload");
    await expect(Promise.resolve(stop())).rejects.toThrow("WORKSPACE_WORKER_DRAIN_FAILED");
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([]);
    expect(jobRows().map(row => ({ status: row.status, attempts: row.attempts }))).toEqual([
      { status: "pending", attempts: 0 }, { status: "pending", attempts: 0 },
    ]);
  });

  it.each(["background_jobs", "domain_outbox"] as const)(
    "waits for all recovery writes when %s is paused and the other chain fails",
    async pausedTable => {
      await seedJobs();
      seedEvents();
      // Real claims produce two stale leases in each queue; neither recovery
      // service nor its SQL/guards are replaced by a fake implementation.
      await jobs.claimNextJob([JOB]);
      await jobs.claimNextJob([JOB]);
      await outbox.claimNextOutbox([EVENT]);
      await outbox.claimNextOutbox([EVENT]);
      vi.setSystemTime(new Date("2026-12-04T01:00:00Z"));
      const block = gate(), calls: number[] = [];
      let prepared = 0, pausedUpdates = 0, recoveredWrites = 0, failedUpdates = 0;
      const prepare = sqlite.prepare.bind(sqlite);
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      // Intercept only this fixture's SQLite boundary: hold the first UPDATE
      // result until explicitly released, then execute the original statement.
      // Every subsequent recovery UPDATE is real and must finish before stop.
      vi.spyOn(sqlite, "prepare").mockImplementation(sql => {
        prepared++;
        const statement = prepare(sql);
        const table = /^update "(background_jobs|domain_outbox)"/i.exec(sql)?.[1];
        if (!table) return statement;
        return new Proxy(statement, { get(target, property) {
          if (property === "run") return (...params: unknown[]) => {
            if (table !== pausedTable) {
              failedUpdates++;
              throw Error("synthetic private recovery SQL payload");
            }
            const execute = () => {
              const result = Reflect.apply(target.run, target, params);
              recoveredWrites++;
              return result;
            };
            return pausedUpdates++ === 0 ? block.promise.then(execute) : execute();
          };
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        } });
      });
      const stop = start({
        jobHandlers: { [JOB]: async job => { calls.push(job.id); return {}; } },
        outboxHandlers: { [EVENT]: async event => { calls.push(event.id); } },
      });
      const completion = stop(); // Stop before either recovery chain settles.
      expect(stop()).toBe(completion);
      let settled = false, error: unknown;
      const observed = completion.then(
        () => { settled = true; },
        reason => { settled = true; error = reason; },
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(pausedUpdates).toBe(1);
      expect(failedUpdates).toBe(1);
      expect(recoveredWrites).toBe(0);
      expect(settled).toBe(false);
      const pausedRows = pausedTable === "background_jobs" ? jobRows : eventRows;
      const failedRows = pausedTable === "background_jobs" ? eventRows : jobRows;
      expect(pausedRows().every(row => row.runToken !== null && row.attempts === 1)).toBe(true);
      expect(calls).toEqual([]);
      block.release();
      await observed;
      expect(settled).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("WORKSPACE_WORKER_DRAIN_FAILED");
      expect(recoveredWrites).toBe(2);
      expect(pausedRows().map(row => ({ status: row.status, runToken: row.runToken, attempts: row.attempts }))).toEqual([
        { status: "pending", runToken: null, attempts: 1 },
        { status: "pending", runToken: null, attempts: 1 },
      ]);
      expect(failedRows().every(row => row.runToken !== null && row.attempts === 1)).toBe(true);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic private recovery SQL payload");
      const queriesAfterStop = prepared;
      await vi.advanceTimersByTimeAsync(100);
      expect(prepared).toBe(queriesAfterStop);
      expect(recoveredWrites).toBe(2);
      expect(calls).toEqual([]);
    },
  );
});
