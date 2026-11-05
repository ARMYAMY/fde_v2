import { spawn } from "node:child_process";

type Options = {
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  graceMs?: number;
  heartbeatMs?: number;
  onEvent?: (event: string, elapsedMs: number) => void;
};

/** Each hosted check owns its process group; a TERM handler cannot disable its deadline. */
export function runBoundedProcess(command: string, args: string[], options: Options) {
  if (process.platform !== "linux") throw Error("Hosted Linux checks only");
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }>((resolve, reject) => {
    const started = Date.now();
    const child = spawn(command, args, { env: options.env, stdio: "inherit", detached: true });
    let timedOut = false;
    let settled = false;
    let force: ReturnType<typeof setTimeout> | undefined;
    const emit = (event: string) => options.onEvent?.(event, Date.now() - started);
    const signalGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    };
    const heartbeat = setInterval(() => emit("running"), options.heartbeatMs ?? 30_000);
    const deadline = setTimeout(() => {
      timedOut = true;
      emit("timeout-term");
      try { signalGroup("SIGTERM"); } catch (error) { finish(error); return; }
      force = setTimeout(() => {
        emit("timeout-kill");
        try { signalGroup("SIGKILL"); } catch (error) { finish(error); }
      }, options.graceMs ?? 5_000);
    }, options.timeoutMs);
    function finish(error?: unknown, code: number | null = null, signal: NodeJS.Signals | null = null) {
      if (settled) return;
      settled = true;
      clearInterval(heartbeat);
      clearTimeout(deadline);
      if (force) clearTimeout(force);
      // Clean up only descendants of this check, including an orphan test server.
      try { signalGroup("SIGKILL"); } catch (cleanupError) { error ??= cleanupError; }
      emit("exit");
      if (error) reject(error); else resolve({ code, signal, timedOut });
    }
    child.once("error", error => finish(error));
    child.once("exit", (code, signal) => finish(undefined, code, signal));
  });
}
