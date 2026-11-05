import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { backgroundJobs, domainOutbox } from "@db/schema";
import { adminQuery, createRouter } from "../middleware";
import { getDb } from "../queries/connection";
import { retryFailedJob } from "../services/backgroundJobs";
import { retryFailedOutbox } from "../services/domainOutbox";
import { operationsStatus } from "../services/operationsStatus";

export const workspaceOpsRouter = createRouter({
  health: adminQuery.query(() => operationsStatus()),
  outbox: adminQuery
    .input(
      z.object({
        status: z.enum(["pending", "processing", "done", "failed"]).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      })
    )
    .query(({ input }) =>
      getDb()
        .select({
          id: domainOutbox.id,
          eventType: domainOutbox.eventType,
          aggregateType: domainOutbox.aggregateType,
          aggregateId: domainOutbox.aggregateId,
          aggregateVersion: domainOutbox.aggregateVersion,
          status: domainOutbox.status,
          attempts: domainOutbox.attempts,
          maxAttempts: domainOutbox.maxAttempts,
          availableAt: domainOutbox.availableAt,
          lastError: domainOutbox.lastError,
          createdAt: domainOutbox.createdAt,
          updatedAt: domainOutbox.updatedAt,
        })
        .from(domainOutbox)
        .where(input.status ? eq(domainOutbox.status, input.status) : undefined)
        .orderBy(desc(domainOutbox.id))
        .limit(input.limit)
    ),

  jobs: adminQuery
    .input(
      z.object({
        status: z.enum(["pending", "running", "done", "failed", "cancelled"]).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      })
    )
    .query(({ input }) =>
      getDb()
        .select({
          id: backgroundJobs.id,
          jobType: backgroundJobs.jobType,
          businessKey: backgroundJobs.businessKey,
          status: backgroundJobs.status,
          progress: backgroundJobs.progress,
          step: backgroundJobs.step,
          attempts: backgroundJobs.attempts,
          maxAttempts: backgroundJobs.maxAttempts,
          availableAt: backgroundJobs.availableAt,
          lastError: backgroundJobs.lastError,
          createdBy: backgroundJobs.createdBy,
          createdAt: backgroundJobs.createdAt,
          updatedAt: backgroundJobs.updatedAt,
        })
        .from(backgroundJobs)
        .where(input.status ? eq(backgroundJobs.status, input.status) : undefined)
        .orderBy(desc(backgroundJobs.id))
        .limit(input.limit)
    ),

  retryOutbox: adminQuery
    .input(z.object({ outboxId: z.number().int().positive() }))
    .mutation(async ({ input }) => ({ retried: await retryFailedOutbox(input.outboxId) })),

  retryJob: adminQuery
    .input(z.object({ jobId: z.number().int().positive() }))
    .mutation(async ({ input }) => ({ retried: await retryFailedJob(input.jobId) })),
});
