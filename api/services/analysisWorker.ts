/**
 * api/services/analysisWorker.ts — 串行异步任务执行器（v2.1）
 *
 * 原则：createFromPack 立即返回，AI 分析在后台串行执行。
 * 进程重启后由 recoverPendingTasks 恢复持久化任务；补偿扫描只负责
 * 为从未创建过任务的历史拜访补建任务。
 */
import { eq, or, sql } from "drizzle-orm";
import { analysisTasks } from "@db/schema";
import { getDb } from "../queries/connection";
import { runVisitAnalysis } from "./analysisService";
import { runVisitBrief } from "./briefService";
import { getFailureTransition, MAX_TASK_ATTEMPTS } from "./analysisTaskLifecycle";
import { claimAnalysisTask } from "./analysisTaskStore";
import { aiWorkPaused } from "./aiServiceConfig";
import { aiHasCapacity } from "./aiResources";
import { appLifecycle } from "../core/runtime/lifecycle";

const queue: number[] = [];
let running = false;
let activeTaskId: number | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
appLifecycle.onStop("visit-analysis", () => { clearTimeout(retryTimer); });

export function enqueueAnalysis(taskId: number) {
  if (appLifecycle.isStopping()) return; // Durable pending work resumes on restart.
  if (taskId !== activeTaskId && !queue.includes(taskId)) queue.push(taskId);
  void pump();
}

/** Recover durable tasks after an unclean shutdown. */
export async function recoverPendingTasks(): Promise<{ queued: number; failed: number }> {
  return appLifecycle.track(recoverPendingTasksBody);
}

async function recoverPendingTasksBody(): Promise<{ queued: number; failed: number }> {
  const db = getDb();
  const tasks = await db
    .select()
    .from(analysisTasks)
    .where(or(eq(analysisTasks.status, "pending"), eq(analysisTasks.status, "running")));

  let queued = 0;
  let failed = 0;

  for (const task of tasks) {
    if (task.retryCount >= MAX_TASK_ATTEMPTS) {
      await db
        .update(analysisTasks)
        .set({
          status: "failed",
          step: "failed",
          errorMsg: task.errorMsg || "任务已达到最大尝试次数",
          completedAt: new Date(),
          version: sql`${analysisTasks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(analysisTasks.id, task.id));
      failed++;
      continue;
    }

    if (task.status === "running") {
      const transition = getFailureTransition(task.retryCount);
      if (transition.status === "failed") {
        await db
          .update(analysisTasks)
          .set({
            retryCount: transition.retryCount,
            status: "failed",
            step: "failed",
            progress: 0,
            errorMsg: "服务重启时发现任务执行中断",
            completedAt: new Date(),
            version: sql`${analysisTasks.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(analysisTasks.id, task.id));
        failed++;
        continue;
      }

      await db
        .update(analysisTasks)
        .set({
          retryCount: transition.retryCount,
          status: "pending",
          step: "recovered",
          progress: 0,
          errorMsg: "服务重启时发现任务执行中断，已恢复排队",
          completedAt: null,
          version: sql`${analysisTasks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(analysisTasks.id, task.id));
    }

    enqueueAnalysis(task.id);
    queued++;
  }

  return { queued, failed };
}

async function pump() {
  if (running || appLifecycle.isStopping()) return;
  return appLifecycle.track(pumpBody);
}

async function pumpBody() {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0 && !appLifecycle.isStopping()) {
      if (aiWorkPaused() || !aiHasCapacity()) break;
      const taskId = queue.shift()!;
      activeTaskId = taskId;
      try {
        const task = await claimAnalysisTask(taskId);
        if (!task) continue;

        if (task.type === "visit_analysis") {
          await runVisitAnalysis(taskId, { version: task.version });
        } else if (task.type === "visit_brief") {
          await runVisitBrief(taskId);
        }
      } catch (err) {
        console.error(`[analysisWorker] task ${taskId} error:`, err);
      } finally {
        activeTaskId = null;
      }
    }
  } finally {
    running = false;
    if (queue.length > 0 && !appLifecycle.isStopping()) {
      retryTimer = setTimeout(() => void pump(), 5_000);
      retryTimer.unref?.();
    }
  }
}
