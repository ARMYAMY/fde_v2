import { assertRuntimeEnv, env } from "./lib/env";
import { createApp } from "./app";
import { appLifecycle, installShutdownSignals } from "./core/runtime/lifecycle";
import { registerHttpShutdown, scheduleAppWork } from "./core/runtime/startup";

assertRuntimeEnv();

const app = createApp();

export default app;

if (env.isProduction) installShutdownSignals(appLifecycle);

async function startApplication() {

  // 记忆沉淀 worker：开发与生产都启动（函数内按 FEATURE_OPENJIUWEN_MEMORY_AUTO 门控）。
  const { startOpenjiuwenMemoryWorker } = await import("./workers/openjiuwenMemoryWorker");
  if (appLifecycle.isStopping()) return;
  startOpenjiuwenMemoryWorker();

  if (env.isProduction) {
    const { serve } = await import("@hono/node-server");
    const { serveStaticFiles } = await import("./lib/vite");
    if (appLifecycle.isStopping()) return;
    serveStaticFiles(app);

    const port = parseInt(process.env.PORT || "3000");
    const guardedFetch: typeof app.fetch = (...args) => appLifecycle.isStopping()
      ? new Response("Service restarting", { status: 503, headers: { "Retry-After": "1" } })
      : app.fetch(...args);
    const server = serve({
      fetch: guardedFetch,
      port,
      hostname: process.env.FDE_BIND_HOST || undefined,
      serverOptions: { maxHeaderSize: 1024 * 1024 },
    }, () => {
      console.log(`Server running on http://localhost:${port}/`);
    });
    registerHttpShutdown(server);

    if (env.visitAiAnalysisEnabled) {
      // 先恢复持久化任务，再运行补偿扫描。补偿扫描不会绕过最终失败状态。
      const { recoverPendingTasks } = await import("./services/analysisWorker");
      const { compensateMissingAnalyses } = await import("./services/analysisService");
      if (appLifecycle.isStopping()) return;
      const compensate = () =>
        compensateMissingAnalyses()
          .then((n) => {
            if (n > 0) console.log(`[compensate] 补建 ${n} 个分析任务`);
          })
          .catch((err) => console.error("[compensate] error:", err));

      const recoverAndCompensate = async () => {
        try {
          const result = await recoverPendingTasks();
          console.log(
            `[AnalysisWorker] recovered: queued=${result.queued}, terminalFailed=${result.failed}`
          );
        } catch (err) {
          console.error("[recover] error:", err);
          return;
        }
        await compensate();
      };

      scheduleAppWork("visit-startup", recoverAndCompensate, 5_000);
      scheduleAppWork("visit-compensation", compensate, 30_000, 30_000);
    } else {
      console.log("[AnalysisWorker] visit AI analysis disabled by feature flag");
    }

    if (env.featureProjectMemoryWorker) {
      const { recoverWorkspaceWork, startWorkspaceWorker } = await import("./services/workspaceWorker");
      if (appLifecycle.isStopping()) return;
      appLifecycle.track(recoverWorkspaceWork)
        .then((result) => console.log(`[WorkspaceWorker] recovered ${JSON.stringify(result)}`))
        .catch((error) => console.error("[WorkspaceWorker] recovery error:", error));
      const { workspaceAiJobHandlers } = await import("./services/projectMemoryAi");
      if (appLifecycle.isStopping()) return;
      appLifecycle.onStop("workspace", startWorkspaceWorker({ jobHandlers: workspaceAiJobHandlers }));
    } else {
      console.log("[WorkspaceWorker] disabled by feature flag");
    }

    // openJiuwen 知识库同步：进程内定时轮询（默认开发开、生产需 FEATURE_OPENJIUWEN_KB_SYNC=true）。
    const { startOpenjiuwenKbWorker } = await import("./workers/openjiuwenKbWorker");
    if (appLifecycle.isStopping()) return;
    startOpenjiuwenKbWorker();

    // 里程碑提醒独立于 AI 服务：启动后与每 30 分钟执行一次，幂等生成任务。
    const { checkDueMilestones } = await import("./services/milestoneService");
    if (appLifecycle.isStopping()) return;
    const checkMilestones = () =>
      checkDueMilestones()
        .then((result) => {
          if (result.created > 0 || result.overdueUpdated > 0) {
            console.log(`[milestones] created=${result.created}, overdue=${result.overdueUpdated}`);
          }
        })
        .catch((err) => console.error("[milestones] error:", err));
    scheduleAppWork("milestones", checkMilestones, 10_000, 30 * 60_000);
  }
}

await appLifecycle.track(startApplication).catch(() => {
  console.error("APP_STARTUP_FAILED");
  if (env.isProduction) void appLifecycle.stop().then(() => process.exit(1));
});
