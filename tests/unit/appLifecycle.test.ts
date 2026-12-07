import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createLifecycle, installShutdownSignals, ShutdownCancellation } from "../../api/core/runtime/lifecycle";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(done => { release = done; });
  return { promise, release };
}
describe("application shutdown coordination", () => {
  it.each([true, false])("distinguishes owner cancellation from an ordinary error with the same message: %s", async expected => {
    const runtime = createLifecycle(), pending = gate();
    const work = runtime.track(async () => {
      await pending.promise;
      throw expected ? new ShutdownCancellation("DOCUMENT_PARSE_ABORTED") : Error("DOCUMENT_PARSE_ABORTED");
    });
    const caught = work.catch(() => undefined), stop = runtime.stop();
    pending.release(); await caught;
    await expect(stop).resolves.toEqual({ status: expected ? "stopped" : "failed" });
  });
  it("refuses new work immediately, joins repeated stop and waits for every accepted operation", async () => {
    const runtime = createLifecycle(), a = gate(), b = gate();
    const workA = runtime.track(() => a.promise), workB = runtime.track(() => b.promise);
    const stop = runtime.stop();
    expect(runtime.stop()).toBe(stop);
    const dispatch = vi.fn();
    await expect(runtime.track(dispatch)).rejects.toThrow("APP_STOPPING");
    expect(dispatch).not.toHaveBeenCalled();
    let done = false;
    void stop.then(() => { done = true; });
    a.release(); await workA;
    expect(done).toBe(false);
    b.release(); await workB;
    await expect(stop).resolves.toEqual({ status: "stopped" });
  });
  it("does not fail fast when one stopper rejects and another is still writing", async () => {
    const runtime = createLifecycle(), writing = gate();
    runtime.onStop("broken", () => { throw Error("private fixture SQL"); });
    runtime.onStop("writer", () => writing.promise);
    const stop = runtime.stop();
    let done = false;
    void stop.then(() => { done = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(done).toBe(false);
    writing.release();
    await expect(stop).resolves.toEqual({ status: "failed" });
  });
  it("waits for a stopper registered by startup already in flight, once only", async () => {
    const runtime = createLifecycle(), startup = gate(), late = gate();
    const work = runtime.track(async () => {
      await startup.promise;
      runtime.onStop("late", callback);
    });
    const callback = vi.fn(() => late.promise);
    const stop = runtime.stop();
    startup.release(); await work;
    expect(callback).toHaveBeenCalledTimes(1);
    late.release();
    await expect(stop).resolves.toEqual({ status: "stopped" });
  });
  it("bounds a stuck operation without pretending it completed", async () => {
    vi.useFakeTimers();
    const runtime = createLifecycle(100), blocked = gate();
    const work = runtime.track(() => blocked.promise);
    const stop = runtime.stop();
    await vi.advanceTimersByTimeAsync(100);
    await expect(stop).resolves.toEqual({ status: "timeout" });
    blocked.release(); await work;
    await expect(stop).resolves.toEqual({ status: "timeout" });
  });
  it("handles repeated signals once and reports a fixed failure without payloads", async () => {
    const runtime = createLifecycle(), emitter = new EventEmitter(), exit = vi.fn();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    runtime.onStop("bad", () => Promise.reject(Error("private fixture SQL")));
    const remove = installShutdownSignals(runtime, emitter as unknown as NodeJS.Process, exit);
    emitter.emit("SIGTERM"); emitter.emit("SIGINT"); emitter.emit("SIGTERM");
    await runtime.stop(); await Promise.resolve();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("APP_SHUTDOWN_FAILED");
    remove(); expect(emitter.listenerCount("SIGTERM")).toBe(0);
  });
  it("invokes a stopper registered during another stopper once, and rejects duplicate owners", async () => {
    const runtime = createLifecycle(), late = vi.fn();
    runtime.onStop("first", () => runtime.onStop("late", late));
    await expect(runtime.stop()).resolves.toEqual({ status: "stopped" });
    expect(late).toHaveBeenCalledTimes(1);
    expect(() => runtime.onStop("late", late)).toThrow("DUPLICATE_SHUTDOWN_OWNER");
    expect(() => createLifecycle(30_000)).toThrow("INVALID_SHUTDOWN_BUDGET");
  });
  it("cancels app schedules and waits for the underlying HTTP close callback", async () => {
    vi.useFakeTimers();
    const { appLifecycle } = await import("../../api/core/runtime/lifecycle");
    const { registerHttpShutdown, scheduleAppWork } = await import("../../api/core/runtime/startup");
    let closeDone!: (error?: Error) => void;
    const server = { close: vi.fn((callback: (error?: Error) => void) => { closeDone = callback; }), closeIdleConnections: vi.fn() };
    registerHttpShutdown(server);
    const scan = vi.fn(async () => undefined);
    scheduleAppWork("fixture-scan", scan, 10, 20);
    await vi.advanceTimersByTimeAsync(31);
    expect(scan).toHaveBeenCalledTimes(2);
    const stop = appLifecycle.stop();
    let finished = false;
    void stop.then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(finished).toBe(false);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(server.closeIdleConnections).toHaveBeenCalledTimes(1);
    closeDone();
    await expect(stop).resolves.toEqual({ status: "stopped" });
  });
  it("replaces development hot-reloaded owners without losing their in-flight cleanup", async () => {
    const runtime = createLifecycle(25_000, true), oldWork = gate();
    const oldStop = vi.fn(() => oldWork.promise), newStop = vi.fn();
    runtime.onStop("reloaded-worker", oldStop);
    runtime.onStop("reloaded-worker", newStop);
    expect(oldStop).toHaveBeenCalledTimes(1);
    const stop = runtime.stop();
    expect(newStop).toHaveBeenCalledTimes(1);
    let finished = false;
    void stop.then(() => { finished = true; });
    await Promise.resolve(); expect(finished).toBe(false);
    oldWork.release(); await expect(stop).resolves.toEqual({ status: "stopped" });
  });
  it("forwards shutdown cancellation to the existing KB sync boundary and waits for its result", async () => {
    vi.resetModules();
    let signal!: AbortSignal;
    const persisted = gate();
    const sync = vi.fn(async (options: { signal: AbortSignal }) => {
      signal = options.signal;
      await persisted.promise;
      return { discovered: 0, processed: 0, synced: 0, skipped: 0, failed: 0, errors: [] };
    });
    vi.doMock("../../api/lib/env", () => ({ env: { featureOpenjiuwenKbSync: true } }));
    vi.doMock("../../api/services/openjiuwenKbSync", () => ({ runOpenjiuwenKbSync: sync }));
    try {
      const { appLifecycle } = await import("../../api/core/runtime/lifecycle");
      const { runKbSyncOnce } = await import("../../api/workers/openjiuwenKbWorker");
      const work = runKbSyncOnce("fixture");
      const stop = appLifecycle.stop();
      expect(signal.aborted).toBe(true);
      let finished = false;
      void stop.then(() => { finished = true; });
      await Promise.resolve(); expect(finished).toBe(false);
      persisted.release(); await work;
      await expect(stop).resolves.toEqual({ status: "stopped" });
      expect(await runKbSyncOnce("after-stop")).toBeNull();
      expect(sync).toHaveBeenCalledTimes(1);
    } finally {
      persisted.release();
      vi.doUnmock("../../api/lib/env");
      vi.doUnmock("../../api/services/openjiuwenKbSync");
      vi.resetModules();
    }
  });
  it("runs the production visit recovery at 5s and compensation once at 30s and 60s", async () => {
    vi.resetModules(); vi.useFakeTimers();
    const { appLifecycle } = await import("../../api/core/runtime/lifecycle");
    const { scheduleAppWork } = await import("../../api/core/runtime/startup");
    const calls: number[] = [], start = Date.now();
    const compensate = async () => { calls.push(Date.now() - start); };
    const recover = vi.fn(async () => { await compensate(); });
    scheduleAppWork("visit-startup", recover, 5_000);
    scheduleAppWork("visit-compensation", compensate, 30_000, 30_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([5_000, 30_000, 60_000]);
    await expect(appLifecycle.stop()).resolves.toEqual({ status: "stopped" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([5_000, 30_000, 60_000]);
    vi.resetModules();
  });
});
