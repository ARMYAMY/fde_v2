import { and, eq, sql } from "drizzle-orm";
import { analysisTasks } from "@db/schema";
import { getDb } from "../queries/connection";

export const MAX_TASK_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [5_000, 30_000] as const;

export type FailureTransition = {
  retryCount: number;
  status: "pending" | "failed";
  step: "retry_waiting" | "failed";
};

export type CompensationAction = "skip" | "enqueue" | "create" | "report_inconsistent";

export function getCompensationAction(input: {
  hasCurrentSummary: boolean;
  hasTranscript: boolean;
  latestTaskStatus: string | null;
}): CompensationAction {
  if (input.hasCurrentSummary || !input.hasTranscript) return "skip";
  if (input.latestTaskStatus === null) return "create";
  if (input.latestTaskStatus === "pending") return "enqueue";
  if (input.latestTaskStatus === "done") return "report_inconsistent";
  // running is active; failed is terminal and requires manual retry.
  return "skip";
}

/** Pure transition used by both task types and unit tests. */
export function getFailureTransition(currentRetryCount: number): FailureTransition {
  const retryCount = currentRetryCount + 1;
  const exhausted = retryCount >= MAX_TASK_ATTEMPTS;
  return {
    retryCount,
    status: exhausted ? "failed" : "pending",
    step: exhausted ? "failed" : "retry_waiting",
  };
}

function scheduleRetry(taskId: number, retryCount: number) {
  const delay = RETRY_DELAYS_MS[Math.max(0, retryCount - 1)] ?? RETRY_DELAYS_MS.at(-1)!;
  const timer = setTimeout(() => {
    void import("./analysisWorker")
      .then(({ enqueueAnalysis }) => enqueueAnalysis(taskId))
      .catch((error) => console.error(`[analysisTask] retry enqueue ${taskId} failed:`, error));
  }, delay);
  timer.unref?.();
}

/**
 * Persist one failed attempt. Non-terminal failures become durable pending
 * tasks and are queued again with backoff; terminal failures require an
 * explicit manual retry.
 */
export async function handleTaskFailure(taskId: number, error: unknown): Promise<FailureTransition | null> {
  const db = getDb();
  const task = await db
    .select({ retryCount: analysisTasks.retryCount })
    .from(analysisTasks)
    .where(eq(analysisTasks.id, taskId))
    .get();

  if (!task) return null;

  const resource = (error as { resourceCode?: string } | null)?.resourceCode;
  const transition: FailureTransition = resource === "busy"
    ? { retryCount: task.retryCount, status: "pending", step: "retry_waiting" }
    : resource === "config" || resource === "disabled"
      ? { retryCount: task.retryCount, status: "failed", step: "failed" }
      : getFailureTransition(task.retryCount);
  const errorMsg = error instanceof Error ? error.message : String(error);

  await db
    .update(analysisTasks)
    .set({
      retryCount: transition.retryCount,
      status: transition.status,
      step: transition.step,
      progress: 0,
      errorMsg,
      completedAt: transition.status === "failed" ? new Date() : null,
      version: sql`${analysisTasks.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(analysisTasks.id, taskId));

  if (transition.status === "pending") {
    scheduleRetry(taskId, transition.retryCount);
  }

  return transition;
}

export async function retryFailedTask(
  taskId: number,
  expectedType: "visit_analysis" | "visit_brief"
): Promise<void> {
  const db = getDb();
  const task = await db
    .select({ type: analysisTasks.type, status: analysisTasks.status })
    .from(analysisTasks)
    .where(eq(analysisTasks.id, taskId))
    .get();

  if (!task) throw new Error("任务不存在");
  if (task.type !== expectedType) throw new Error("任务类型不匹配");
  if (task.status !== "failed") throw new Error("只有最终失败的任务可以人工重试");

  await db
    .update(analysisTasks)
    .set({
      status: "pending",
      step: "manual_retry",
      progress: 0,
      retryCount: 0,
      errorMsg: null,
      resultId: null,
      startedAt: new Date(),
      completedAt: null,
      version: sql`${analysisTasks.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(analysisTasks.id, taskId), eq(analysisTasks.status, "failed")));

  const { enqueueAnalysis } = await import("./analysisWorker");
  enqueueAnalysis(taskId);
}
