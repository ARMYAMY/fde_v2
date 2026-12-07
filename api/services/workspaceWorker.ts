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
  maxItems = 20,
  shouldClaim: () => boolean = () => true
) {
  const eventTypes = Object.keys(handlers);
  if (eventTypes.length === 0) return { processed: 0, failed: 0 };
  let processed = 0;
  let failed = 0;
  for (let index = 0; index < maxItems && shouldClaim(); index++) {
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

export async function processJobBatch(
  handlers: Record<string, JobHandler>,
  maxItems = 5,
  shouldClaim: () => boolean = () => true
) {
  const aiTypes = new Set(["project_candidate_extract", "project_organize", "project_summary_generate"]);
  const registeredTypes = Object.keys(handlers);
  if (registeredTypes.length === 0) return { processed: 0, failed: 0 };
  let processed = 0;
  let failed = 0;
  for (let index = 0; index < maxItems && shouldClaim(); index++) {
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
  // Both chains may still write after the other rejects. A drain signal must
  // not settle (or allow a new poll) until every started recovery has finished.
  const [outbox, jobs] = await Promise.allSettled([recoverStaleOutbox(), recoverStaleJobs()]);
  if (outbox.status === "rejected") throw outbox.reason;
  if (jobs.status === "rejected") throw jobs.reason;
  return { outbox: outbox.value, jobs: jobs.value };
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
  let stopping = false;
  let inFlight = Promise.resolve();
  const tick = () => {
    if (busy || stopping) return;
    busy = true;
    inFlight = (async () => {
      try {
        // A lease may still be fresh at startup. Keep recovering on later ticks
        // so an orphaned task does not require another service restart.
        await recoverWorkspaceWork();
        // A claim already initiated before stop is in-flight. Let its handler
        // and fenced completion/failure finish, then refuse the next claim.
        await processOutboxBatch(outboxHandlers, 20, () => !stopping);
        await processJobBatch(jobHandlers, 5, () => !stopping);
      } catch {
        // Do not dump SQL parameters or task payloads into process logs or the
        // drain error. A waiting shutdown coordinator must see a failed poll.
        console.error("[WorkspaceWorker] poll failed; pending work will be retried on the next tick");
        throw new Error("WORKSPACE_WORKER_DRAIN_FAILED");
      } finally {
        busy = false;
      }
    })();
    // Existing callers may ignore stop's new return value. Background polling
    // still has a rejection observer; awaiting the original promise can reject.
    void inFlight.catch(() => undefined);
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
  return () => {
    stopping = true;
    clearInterval(timer);
    return inFlight;
  };
}
