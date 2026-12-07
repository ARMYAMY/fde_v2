import type { Server } from "node:http";
import { appLifecycle } from "./lifecycle";

export function registerHttpShutdown(server: Pick<Server, "close" | "closeIdleConnections">) {
  appLifecycle.onStop("http", () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(Error("HTTP_CLOSE_FAILED")) : resolve());
    server.closeIdleConnections();
  }));
}

export function scheduleAppWork(name: string, operation: () => Promise<unknown>, initialMs: number, intervalMs?: number) {
  const run = () => {
    if (appLifecycle.isStopping()) return;
    void appLifecycle.track(operation).catch(() => console.warn("APP_SCHEDULE_FAILED", name));
  };
  const startup = setTimeout(run, initialMs);
  const interval = intervalMs === undefined ? undefined : setInterval(run, intervalMs);
  appLifecycle.onStop(name, () => { clearTimeout(startup); clearInterval(interval); });
}
