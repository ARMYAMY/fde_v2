import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { backgroundJobs } from "@db/schema";
import { getDb } from "../queries/connection";
import { retryDelayMs } from "./domainOutbox";
import { claimOrYieldOnBusy } from "./sqliteContention";

export const JOB_LOCK_TIMEOUT_MS = 10 * 60_000;

/** A deterministic input failure needs new input, rather than automatic retries. */
export class NonRetryableJobError extends Error {}

export async function enqueueBackgroundJob(input: {
  jobType: string;
  businessKey: string;
  payload: Record<string, unknown>;
  createdBy?: number | null;
  maxAttempts?: number;
}) {
  await getDb()
    .insert(backgroundJobs)
    .values({
      jobType: input.jobType,
      businessKey: input.businessKey,
      payloadJson: input.payload,
      createdBy: input.createdBy ?? null,
      maxAttempts: input.maxAttempts ?? 5,
    })
    .onConflictDoNothing();
  const rows = await getDb()
    .select({ id: backgroundJobs.id, status: backgroundJobs.status })
    .from(backgroundJobs)
    .where(eq(backgroundJobs.businessKey, input.businessKey))
    .limit(1);
  return rows[0]!;
}

export async function claimNextJob(jobTypes?: string[]) {
  const now = new Date();
  const runToken = randomUUID();
  return claimOrYieldOnBusy(() => getDb().transaction((tx) => {
    const filters = [eq(backgroundJobs.status, "pending"), lte(backgroundJobs.availableAt, now)];
    if (jobTypes?.length) filters.push(inArray(backgroundJobs.jobType, jobTypes));
    const candidate = tx
      .select()
      .from(backgroundJobs)
      .where(and(...filters))
      .orderBy(asc(backgroundJobs.id))
      .limit(1)
      .get();
    if (!candidate) return null;
    const result = tx
      .update(backgroundJobs)
      .set({
        status: "running",
        runToken,
        lockedAt: now,
        attempts: sql`${backgroundJobs.attempts} + 1`,
        step: "running",
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, candidate.id),
          eq(backgroundJobs.status, "pending"),
          eq(backgroundJobs.attempts, candidate.attempts)
        )
      )
      .run();
    return result.changes === 1
      ? { ...candidate, status: "running" as const, runToken, attempts: candidate.attempts + 1 }
      : null;
  }));
}

export async function updateJobProgress(
  jobId: number,
  runToken: string,
  progress: number,
  step: string
) {
  const boundedProgress = Math.max(0, Math.min(100, Math.trunc(progress)));
  const result = await getDb()
    .update(backgroundJobs)
    .set({ progress: boundedProgress, step: step.slice(0, 200), lockedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(backgroundJobs.id, jobId),
        eq(backgroundJobs.status, "running"),
        eq(backgroundJobs.runToken, runToken)
      )
    );
  return result.changes === 1;
}

export async function completeJob(
  jobId: number,
  runToken: string,
  resultJson: Record<string, unknown> | null = null
) {
  const now = new Date();
  const result = await getDb()
    .update(backgroundJobs)
    .set({
      status: "done",
      progress: 100,
      step: "done",
      resultJson,
      runToken: null,
      lockedAt: null,
      lastError: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(backgroundJobs.id, jobId),
        eq(backgroundJobs.status, "running"),
        eq(backgroundJobs.runToken, runToken)
      )
    );
  return result.changes === 1;
}

export async function failJob(jobId: number, runToken: string, error: unknown) {
  const current = await getDb()
    .select({ attempts: backgroundJobs.attempts, maxAttempts: backgroundJobs.maxAttempts })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.id, jobId),
        eq(backgroundJobs.status, "running"),
        eq(backgroundJobs.runToken, runToken)
      )
    )
    .limit(1);
  if (!current[0]) return false;
  const resource = (error as { resourceCode?: string } | null)?.resourceCode;
  const deferred = resource === "busy";
  const exhausted = !deferred && (resource === "config" || resource === "disabled" || error instanceof NonRetryableJobError || current[0].attempts >= current[0].maxAttempts);
  const now = new Date();
  const result = await getDb()
    .update(backgroundJobs)
    .set({
      status: exhausted ? "failed" : "pending",
      ...(deferred ? { attempts: Math.max(0, current[0].attempts - 1) } : {}),
      step: exhausted ? "failed" : "retry_waiting",
      progress: 0,
      runToken: null,
      lockedAt: null,
      lastError: String(error instanceof Error ? error.message : error).slice(0, 2000),
      availableAt: exhausted ? now : new Date(now.getTime() + retryDelayMs(current[0].attempts)),
      completedAt: exhausted ? now : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(backgroundJobs.id, jobId),
        eq(backgroundJobs.status, "running"),
        eq(backgroundJobs.runToken, runToken)
      )
    );
  return result.changes === 1;
}

export async function recoverStaleJobs(now = new Date()) {
  const cutoff = new Date(now.getTime() - JOB_LOCK_TIMEOUT_MS);
  const stale = await getDb()
    .select({ id: backgroundJobs.id, attempts: backgroundJobs.attempts, maxAttempts: backgroundJobs.maxAttempts, runToken: backgroundJobs.runToken })
    .from(backgroundJobs)
    .where(and(eq(backgroundJobs.status, "running"), lt(backgroundJobs.lockedAt, cutoff)));
  let recovered = 0;
  let failed = 0;
  for (const job of stale) {
    const exhausted = job.attempts >= job.maxAttempts;
    const result = await getDb()
      .update(backgroundJobs)
      .set({
        status: exhausted ? "failed" : "pending",
        step: exhausted ? "failed" : "recovered",
        progress: 0,
        runToken: null,
        lockedAt: null,
        lastError: "服务重启或执行超时，任务锁已回收",
        availableAt: now,
        completedAt: exhausted ? now : null,
        updatedAt: now,
      })
      .where(and(
        eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, "running"),
        job.runToken === null ? isNull(backgroundJobs.runToken) : eq(backgroundJobs.runToken, job.runToken),
        eq(backgroundJobs.attempts, job.attempts), eq(backgroundJobs.maxAttempts, job.maxAttempts),
        lt(backgroundJobs.lockedAt, cutoff),
      ))
      .run();
    if (result.changes === 1) {
      if (exhausted) failed++;
      else recovered++;
    }
  }
  return { recovered, failed };
}

export async function retryFailedJob(jobId: number) {
  const result = await getDb()
    .update(backgroundJobs)
    .set({
      status: "pending",
      step: "manual_retry",
      progress: 0,
      attempts: 0,
      availableAt: new Date(),
      runToken: null,
      lockedAt: null,
      lastError: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(backgroundJobs.id, jobId), eq(backgroundJobs.status, "failed")));
  return result.changes === 1;
}
