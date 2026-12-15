/**
 * openJiuwen 知识库同步 worker：进程内定时轮询（与里程碑检查同模式，无额外部署）。
 *
 * 用 `FEATURE_OPENJIUWEN_KB_SYNC` 控制：默认开发环境开启、生产环境关闭（向量调用
 * 会消耗商汤额度，生产要显式打开）。单实例互斥：同一进程内不并发跑两轮。
 */
import { env } from "../lib/env";
import { runOpenjiuwenKbSync } from "../services/openjiuwenKbSync";
import { appLifecycle } from "../core/runtime/lifecycle";

const DEFAULT_INTERVAL_MS = 15 * 60_000;

export function kbSyncIntervalMs(): number {
  const value = Number(process.env.OPENJIUWEN_KB_SYNC_INTERVAL_MS);
  return Number.isFinite(value) && value >= 60_000 ? value : DEFAULT_INTERVAL_MS;
}

let running = false;
const timers = new Set<ReturnType<typeof setTimeout>>();
let activeController: AbortController | undefined;
appLifecycle.onStop("openjiuwen-kb", () => {
  for (const timer of timers) clearTimeout(timer);
  // The existing sync implementation returns not-yet-processed claimed items
  // to pending when aborted, instead of leaving them syncing on a normal stop.
  activeController?.abort();
});

/** 跑一轮同步；已在跑时直接返回 null（避免重复领取任务）。 */
export async function runKbSyncOnce(reason: string) {
  if (running || appLifecycle.isStopping()) return null;
  return appLifecycle.track(() => syncBody(reason));
}

async function syncBody(reason: string) {
  running = true;
  const controller = new AbortController();
  activeController = controller;
  try {
    const result = await runOpenjiuwenKbSync({ batch: 20, signal: controller.signal });
    if (result.discovered || result.processed || result.failed) {
      console.log(
        `[OpenjiuwenKb] ${reason} discovered=${result.discovered} synced=${result.synced} skipped=${result.skipped} failed=${result.failed}`
      );
    }
    return result;
  } catch (error) {
    if (appLifecycle.isStopping()) throw Error("KB_SHUTDOWN_DRAIN_FAILED");
    console.error(`[OpenjiuwenKb] ${reason} error: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  } finally {
    running = false;
    if (activeController === controller) activeController = undefined;
  }
}

export function startOpenjiuwenKbWorker(): () => void {
  if (appLifecycle.isStopping()) return () => undefined;
  if (!env.featureOpenjiuwenKbSync) {
    console.log("[OpenjiuwenKb] sync worker disabled by feature flag");
    return () => undefined;
  }
  // track() still reports the failed drain; observe this public async wrapper
  // too so a background timer does not create an unhandled rejection on stop.
  const run = (reason: string) => void runKbSyncOnce(reason).catch(() => console.error("KB_SHUTDOWN_DRAIN_FAILED"));
  const startup = setTimeout(() => run("startup"), 30_000);
  startup.unref?.();
  const timer = setInterval(() => run("interval"), kbSyncIntervalMs());
  timers.add(startup);
  timers.add(timer);
  timer.unref?.();
  console.log(`[OpenjiuwenKb] sync worker started, interval=${kbSyncIntervalMs()}ms`);
  return () => {
    clearTimeout(startup);
    clearInterval(timer);
    timers.delete(startup);
    timers.delete(timer);
  };
}
