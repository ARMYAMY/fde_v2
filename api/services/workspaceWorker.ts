import type { backgroundJobs, domainOutbox } from "@db/schema";
import { aiWorkPaused } from "./aiServiceConfig";
import { aiHasCapacity } from "./aiResources";
import {
  claimNextJob,
  completeJob,
  failJob,
  recoverStaleJobs,
  updateJobProgress,
} from "./backgroundJobs";
import {
  claimNextOutbox,
  completeOutbox,
  failOutbox,
  recoverStaleOutbox,
} from "./domainOutbox";

type OutboxRow = typeof domainOutbox.$inferSelect & { runToken: string };
type JobRow = typeof backgroundJobs.$inferSelect & { runToken: string };

export type OutboxHandler = (event: OutboxRow) => Promise<void>;
export type JobHandler = (
  job: JobRow,
  progress: (value: number, step: string) => Promise<boolean>
) => Promise<Record<string, unknown> | null>;

export async function processOutboxBatch(
  handlers: Record<string, OutboxHandler>,
  maxItems = 20
) {
  const eventTypes = Object.keys(handlers);
  if (eventTypes.length === 0) return { processed: 0, failed: 0 };
  let processed = 0;
  let failed = 0;
  for (let index = 0; index < maxItems; index++) {
    const event = await claimNextOutbox(eventTypes);
    if (!event) break;
    try {
      await handlers[event.eventType](event as OutboxRow);
      if (await completeOutbox(event.id, event.runToken)) processed++;
    } catch (error) {
      await failOutbox(event.id, event.runToken, error);
      failed++;
    }
  }
  return { processed, failed };
}

export async function processJobBatch(handlers: Record<string, JobHandler>, maxItems = 5) {
  const aiTypes = new Set(["project_candidate_extract", "project_organize", "project_summary_generate"]);
  const registeredTypes = Object.keys(handlers);
  if (registeredTypes.length === 0) return { processed: 0, failed: 0 };
  let processed = 0;
  let failed = 0;
  for (let index = 0; index < maxItems; index++) {
    const jobTypes = registeredTypes.filter(type => !aiTypes.has(type) || (!aiWorkPaused() && aiHasCapacity()));
    if (!jobTypes.length) break;
    const job = await claimNextJob(jobTypes);
    if (!job) break;
    try {
      const result = await handlers[job.jobType](job as JobRow, (value, step) =>
        updateJobProgress(job.id, job.runToken, value, step)
      );
      if (await completeJob(job.id, job.runToken, result)) processed++;
    } catch (error) {
      await failJob(job.id, job.runToken, error);
      failed++;
    }
  }
  return { processed, failed };
}

export async function recoverWorkspaceWork() {
  const [outbox, jobs] = await Promise.all([recoverStaleOutbox(), recoverStaleJobs()]);
  return { outbox, jobs };
}

export function startWorkspaceWorker(input?: {
  outboxHandlers?: Record<string, OutboxHandler>;
  jobHandlers?: Record<string, JobHandler>;
  intervalMs?: number;
}) {
  const outboxHandlers = input?.outboxHandlers ?? {};
  const jobHandlers = input?.jobHandlers ?? {};
  const intervalMs = input?.intervalMs ?? 5_000;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      // A lease may still be fresh at startup. Keep recovering on later ticks
      // so an orphaned task does not require another service restart.
      await recoverWorkspaceWork();
      await processOutboxBatch(outboxHandlers);
      await processJobBatch(jobHandlers);
    } catch {
      // Do not dump SQL parameters or task payloads into process logs.
      console.error("[WorkspaceWorker] poll failed; pending work will be retried on the next tick");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
