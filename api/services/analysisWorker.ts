/**
 * api/services/analysisWorker.ts — 串行异步任务执行器（v2.1）
 *
 * 原则：createFromPack 立即返回，AI 分析在后台串行执行。
 * 进程重启后由补偿扫描（compensateMissingAnalyses）兜底，不丢任务。
 */
import { runVisitAnalysis } from "./analysisService";
import { runVisitBrief } from "./briefService";

const queue: number[] = [];
let running = false;

export function enqueueAnalysis(taskId: number) {
  if (!queue.includes(taskId)) queue.push(taskId);
  void pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0) {
      const taskId = queue.shift()!;
      try {
        const { getDb } = await import("../queries/connection");
        const { analysisTasks } = await import("@db/schema");
        const { eq } = await import("drizzle-orm");
        const rows = await getDb()
          .select()
          .from(analysisTasks)
          .where(eq(analysisTasks.id, taskId))
          .limit(1);
        const task = rows[0];
        if (!task || task.status === "done" || task.status === "failed") continue;

        if (task.type === "visit_analysis") {
          await runVisitAnalysis(taskId);
        } else if (task.type === "visit_brief") {
          await runVisitBrief(taskId);
        }
      } catch (err) {
        console.error(`[analysisWorker] task ${taskId} error:`, err);
      }
    }
  } finally {
    running = false;
  }
}
