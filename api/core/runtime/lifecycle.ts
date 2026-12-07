export type StopResult = { status: "stopped" | "failed" | "timeout" };
/** Only an owner-initiated shutdown cancellation; matching an error message is insufficient. */
export class ShutdownCancellation extends Error {}

/** Process-local coordination only; durable ownership stays with each queue. */
export function createLifecycle(timeoutMs = 25_000, allowDevelopmentReplacement = false) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs >= 30_000) throw Error("INVALID_SHUTDOWN_BUDGET");
  const pending = new Set<Promise<unknown>>();
  const stoppers = new Map<string, () => unknown>();
  const called = new Set<string>();
  let stopping = false, failed = false;
  let completion: Promise<StopResult> | undefined;
  function observe<T>(promise: Promise<T>): Promise<T> {
    pending.add(promise);
    void promise.then(() => pending.delete(promise), error => {
      pending.delete(promise);
      if (stopping && !(error instanceof ShutdownCancellation)) failed = true;
    });
    return promise;
  }
  function invoke(name: string, stop: () => unknown) {
    if (called.has(name)) return;
    called.add(name);
    try { observe(Promise.resolve(stop())); }
    catch { failed = true; }
  }
  return {
    isStopping: () => stopping,
    track<T>(operation: () => T | Promise<T>): Promise<T> {
      if (stopping) return Promise.reject(Error("APP_STOPPING"));
      try { return observe(Promise.resolve(operation())); }
      catch (error) { return observe(Promise.reject(error)); }
    },
    onStop(name: string, stop: () => unknown) {
      const previous = stoppers.get(name);
      if (previous) {
        if (!allowDevelopmentReplacement || stopping) throw Error("DUPLICATE_SHUTDOWN_OWNER");
        // Vite can reload a Worker while this dependency remains cached. Stop
        // the previous module's timers and still observe its in-flight cleanup.
        try { observe(Promise.resolve(previous())); } catch { failed = true; }
      }
      stoppers.set(name, stop);
      if (stopping) invoke(name, stop);
    },
    stop(): Promise<StopResult> {
      if (completion) return completion;
      let resolve!: (result: StopResult) => void;
      completion = new Promise<StopResult>(done => { resolve = done; });
      stopping = true;
      let finished = false;
      const finish = (status: StopResult["status"]) => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        resolve({ status });
      };
      const deadline = setTimeout(() => finish("timeout"), timeoutMs);
      for (const [name, stop] of stoppers) invoke(name, stop);
      void (async () => {
        // A callback or startup already in flight can register a late stopper.
        // Re-snapshot until all work has settled, including after one rejection.
        while (pending.size) await Promise.allSettled([...pending]);
        finish(failed ? "failed" : "stopped");
      })();
      return completion;
    },
  };
}

export const appLifecycle = createLifecycle(25_000, process.env.NODE_ENV !== "production");

export function installShutdownSignals(
  lifecycle: ReturnType<typeof createLifecycle>,
  host: Pick<NodeJS.Process, "on" | "removeListener"> = process,
  exit: (code: number) => void = code => process.exit(code),
) {
  let requested = false;
  const stop = () => {
    if (requested) return;
    requested = true;
    void lifecycle.stop().then(result => {
      // Fixed messages: never include SQL, task payloads or model credentials.
      console.log(`APP_SHUTDOWN_${result.status.toUpperCase()}`);
      exit(result.status === "stopped" ? 0 : 1);
    });
  };
  host.on("SIGTERM", stop);
  host.on("SIGINT", stop);
  return () => { host.removeListener("SIGTERM", stop); host.removeListener("SIGINT", stop); };
}
