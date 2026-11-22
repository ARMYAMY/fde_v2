import { assertRuntimeEnv, env } from "./lib/env";
import { createApp } from "./app";

assertRuntimeEnv();

const app = createApp();

export default app;

// 记忆沉淀 worker：开发与生产都启动（函数内按 FEATURE_OPENJIUWEN_MEMORY_AUTO 门控）。
const { startOpenjiuwenMemoryWorker } = await import("./workers/openjiuwenMemoryWorker");
startOpenjiuwenMemoryWorker();

if (env.isProduction) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);

  const port = parseInt(process.env.PORT || "3000");
  serve({
    fetch: app.fetch,
    port,
    hostname: process.env.FDE_BIND_HOST || undefined,
    serverOptions: { maxHeaderSize: 1024 * 1024 },
  }, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });

  if (env.visitAiAnalysisEnabled) {
    // 先恢复持久化任务，再运行补偿扫描。补偿扫描不会绕过最终失败状态。
    const { recoverPendingTasks } = await import("./services/analysisWorker");
    const { compensateMissingAnalyses } = await import("./services/analysisService");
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

    setTimeout(() => void recoverAndCompensate(), 5_000);
    setInterval(compensate, 30_000);
  } else {
    console.log("[AnalysisWorker] visit AI analysis disabled by feature flag");
  }

  if (env.featureProjectMemoryWorker) {
    const { recoverWorkspaceWork, startWorkspaceWorker } = await import("./services/workspaceWorker");
    recoverWorkspaceWork()
      .then((result) => console.log(`[WorkspaceWorker] recovered ${JSON.stringify(result)}`))
      .catch((error) => console.error("[WorkspaceWorker] recovery error:", error));
    const { workspaceAiJobHandlers } = await import("./services/projectMemoryAi");
    startWorkspaceWorker({ jobHandlers: workspaceAiJobHandlers });
  } else {
    console.log("[WorkspaceWorker] disabled by feature flag");
  }

  // openJiuwen 知识库同步：进程内定时轮询（默认开发开、生产需 FEATURE_OPENJIUWEN_KB_SYNC=true）。
  const { startOpenjiuwenKbWorker } = await import("./workers/openjiuwenKbWorker");
  startOpenjiuwenKbWorker();

  // 里程碑提醒独立于 AI 服务：启动后与每 30 分钟执行一次，幂等生成任务。
  const { checkDueMilestones } = await import("./services/milestoneService");
  const checkMilestones = () =>
    checkDueMilestones()
      .then((result) => {
        if (result.created > 0 || result.overdueUpdated > 0) {
          console.log(`[milestones] created=${result.created}, overdue=${result.overdueUpdated}`);
        }
      })
      .catch((err) => console.error("[milestones] error:", err));
  setTimeout(() => void checkMilestones(), 10_000);
  setInterval(checkMilestones, 30 * 60_000);
}
