import { appLifecycle } from "./lifecycle";

type ClosableServer = {
  close: (callback: (error?: Error) => void) => unknown;
  closeIdleConnections?: () => void;
};

export function registerHttpShutdown(server: ClosableServer) {
  appLifecycle.onStop("http", () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(Error("HTTP_CLOSE_FAILED")) : resolve());
    server.closeIdleConnections?.();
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
