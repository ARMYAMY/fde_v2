import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { initializeDatabase, readBootstrapBundle } from "../../db/bootstrap/initialize";

it("reports a real SQLite cancellation write failure, preserves syncing state and waits for another writer", async () => {
  const directory = fs.mkdtempSync(path.join(process.env.FDE_TEST_ROOT!, "kb-shutdown-"));
  const filename = path.join(directory, "fixture.sqlite");
  initializeDatabase({ databasePath: filename, bundle: readBootstrapBundle(path.resolve("db/bootstrap")),
    adminUsername: "kb-fixture", adminPassword: "Synthetic-KB-Shutdown-Fixture2026!" });
  const sqlite = new Database(filename), emitter = new EventEmitter(), exit = vi.fn();
  let release!: () => void;
  const writing = new Promise<void>(done => { release = done; });
  let remove = () => {};
  vi.resetModules();
  vi.doMock("../../api/queries/connection", () => ({ getSqliteClient: () => sqlite,
    getDb: () => { throw Error("FIXTURE_SQLITE_ONLY"); } }));
  vi.doMock("../../api/lib/env", async original => {
    const actual = await original<typeof import("../../api/lib/env")>();
    return { ...actual, env: { ...actual.env, featureOpenjiuwenKbSync: true } };
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const { migrateQuoteContractSchema } = await import("../../api/services/quoteContractSchema");
    migrateQuoteContractSchema(sqlite);
    const store = await import("../../api/services/openjiuwenKbStore");
    store.setSyncState("quote_events_id", "0");
    store.setSyncState("quote_contracts_updated_at", "0");
    for (const jobKey of ["fixture-first", "fixture-second"])
      store.enqueueSyncJob({ jobKey, sourceType: "quote_revision", quoteId: 987654, revisionNo: 1 });
    sqlite.exec(`CREATE TRIGGER fixture_pending_failure BEFORE UPDATE OF status ON openjiuwen_kb_sync_jobs
      WHEN OLD.status='syncing' AND NEW.status='pending'
      BEGIN SELECT RAISE(ABORT,'fixture cancellation write failure'); END;`);
    const { appLifecycle, installShutdownSignals } = await import("../../api/core/runtime/lifecycle");
    const { runKbSyncOnce } = await import("../../api/workers/openjiuwenKbWorker");
    const writer = appLifecycle.track(() => writing);
    remove = installShutdownSignals(appLifecycle, emitter as unknown as NodeJS.Process, exit);
    const claim = store.claimSyncJobs;
    vi.spyOn(store, "claimSyncJobs").mockImplementation((...args) => {
      const jobs = claim(...args);
      // Stop at the real batch's first await, after both rows are claimed.
      queueMicrotask(() => emitter.emit("SIGTERM"));
      return jobs;
    });
    await expect(runKbSyncOnce("fixture")).rejects.toThrow("KB_SHUTDOWN_DRAIN_FAILED");
    expect(sqlite.prepare("SELECT status FROM openjiuwen_kb_sync_jobs ORDER BY id").pluck().all())
      .toEqual(["skipped", "syncing"]);
    expect(store.claimSyncJobs(20)).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
    release(); await writer;
    await expect(appLifecycle.stop()).resolves.toEqual({ status: "failed" });
    await Promise.resolve();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledWith("APP_SHUTDOWN_FAILED");
    expect(log).not.toHaveBeenCalledWith("APP_SHUTDOWN_STOPPED");
  } finally {
    release(); remove(); sqlite.close();
    vi.restoreAllMocks(); vi.doUnmock("../../api/queries/connection"); vi.doUnmock("../../api/lib/env"); vi.resetModules();
  }
});
