import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import {
  auditLogs,
  extractionCandidates,
} from "@db/schema";
import { ActionItemCandidatePayloadSchema } from "@contracts/visitAnalysis";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { assertCanReviewVisit, canReviewVisit } from "../services/visitAccessPolicy";
import { acceptCandidate, candidateReviewNavigation, readMaterialCandidates, reviewCommitments } from "../application/customer/commitmentAcceptance";
import { commitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import { visitMaterialResultInput } from "@contracts/visitMaterialOrganization";
import { createContactPrivacyProjection, projectVisitContacts } from "../application/customer/contactPrivacyProjection";

const StatusSchema = z.enum(["pending", "accepted", "rejected"]);

function conflict(message = "候选已被其他人处理，请刷新后重试"): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

export const candidateRouter = createRouter({
  materialCandidates: protectedQuery.input(visitMaterialResultInput)
    .query(({ input, ctx }) => projectVisitContacts(input.visitId, readMaterialCandidates(ctx.user, input))),
  reviewCommitments: protectedQuery.input(commitmentReviewInput)
    .mutation(({ input, ctx }) => reviewCommitments(ctx.user, input)),
  inbox: protectedQuery
    .input(
      z.object({
        customerGroupId: z.number().int().optional(),
        sourceVisitId: z.number().int().optional(),
        sourceSummaryId: z.number().int().positive().optional(),
        status: StatusSchema.optional().default("pending"),
        cursor: z.number().int().optional(),
        limit: z.number().int().min(1).max(50).optional().default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      if (input.sourceVisitId != null) {
        await assertCanReviewVisit(ctx.user, input.sourceVisitId);
      }
      const filters = [eq(extractionCandidates.status, input.status)];
      if (input.customerGroupId != null) {
        filters.push(eq(extractionCandidates.customerGroupId, input.customerGroupId));
      }
      if (input.sourceVisitId != null) {
        filters.push(eq(extractionCandidates.sourceVisitId, input.sourceVisitId));
      }
      if (input.sourceSummaryId != null) filters.push(eq(extractionCandidates.sourceSummaryId, input.sourceSummaryId));
      if (input.cursor != null) filters.push(lt(extractionCandidates.id, input.cursor));
      const rows = await getDb()
        .select()
        .from(extractionCandidates)
        .where(and(...filters))
        .orderBy(desc(extractionCandidates.id))
        .limit(input.limit + 1);

      const visible = [];
      for (const row of rows) {
        if (await canReviewVisit(ctx.user, row.sourceVisitId)) visible.push(row);
        if (visible.length > input.limit) break;
      }
      const hasMore = visible.length > input.limit;
      const privacy = createContactPrivacyProjection();
      const items = visible.slice(0, input.limit).map((row) => privacy.forGroup(row.customerGroupId, {
        ...row,
        payload: ActionItemCandidatePayloadSchema.parse(row.payloadJson),
        payloadJson: undefined,
        reviewNavigation: candidateReviewNavigation(ctx.user, row.id),
      }));
      return {
        items,
        nextCursor: hasMore ? items.at(-1)?.id : undefined,
      };
    }),

  accept: protectedQuery
    .input(
      z.object({
        candidateId: z.number().int(),
        expectedVersion: z.number().int().nonnegative(),
        editedPayload: ActionItemCandidatePayloadSchema.optional(),
        fixedReview: commitmentReviewInput.optional(),
      })
    )
    .mutation(({ input, ctx }) => acceptCandidate(ctx.user, input)),


  reject: protectedQuery
    .input(
      z.object({
        candidateId: z.number().int(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(1000),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const preview = await db
        .select()
        .from(extractionCandidates)
        .where(eq(extractionCandidates.id, input.candidateId))
        .limit(1);
      if (!preview[0]) throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
      await assertCanReviewVisit(ctx.user, preview[0].sourceVisitId);
      return db.transaction((tx) => {
        const result = tx
          .update(extractionCandidates)
          .set({
            status: "rejected",
            reviewedBy: ctx.user.id,
            reviewedAt: new Date(),
            reviewReason: input.reason,
            version: sql`${extractionCandidates.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(extractionCandidates.id, input.candidateId),
              eq(extractionCandidates.status, "pending"),
              eq(extractionCandidates.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1) conflict();
        tx.insert(auditLogs)
          .values({
            actorUserId: ctx.user.id,
            entityType: "extraction_candidate",
            entityId: input.candidateId,
            action: "candidate.rejected",
            beforeJson: { status: "pending", version: input.expectedVersion },
            afterJson: { status: "rejected", reason: input.reason },
            source: "human",
          })
          .run();
        return { success: true as const };
      });
    }),
});

