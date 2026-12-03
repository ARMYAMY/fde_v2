import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import {
  actionItemEvents,
  actionItems,
  auditLogs,
  extractionCandidates,
} from "@db/schema";
import { ActionItemCandidatePayloadSchema } from "@contracts/visitAnalysis";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { assertCanReviewVisit, canReviewVisit } from "../services/visitAccessPolicy";
import { makeActionItemFingerprint } from "../services/candidateDedupe";
import { buildAttachEvidenceUpdate } from "../services/candidateAcceptance";

const StatusSchema = z.enum(["pending", "accepted", "rejected"]);

function conflict(message = "候选已被其他人处理，请刷新后重试"): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

export const candidateRouter = createRouter({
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
      if (input.sourceSummaryId != null) {
        filters.push(eq(extractionCandidates.sourceSummaryId, input.sourceSummaryId));
      }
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
      const items = visible.slice(0, input.limit).map((row) => ({
        ...row,
        payload: ActionItemCandidatePayloadSchema.parse(row.payloadJson),
        payloadJson: undefined,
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
        const candidate = tx
          .select()
          .from(extractionCandidates)
          .where(eq(extractionCandidates.id, input.candidateId))
          .limit(1)
          .get();
        if (!candidate) throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
        if (candidate.status !== "pending" || candidate.version !== input.expectedVersion) conflict();
        if (candidate.candidateType !== "action_item") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "暂不支持该候选类型" });
        }
        const payload = ActionItemCandidatePayloadSchema.parse(
          input.editedPayload ?? candidate.payloadJson
        );
        const now = new Date();
        let actionItemId: number;

        if (candidate.operation === "create") {
          const fingerprint = makeActionItemFingerprint({
            groupId: candidate.customerGroupId,
            owner: payload.owner,
            content: payload.content,
          });
          const duplicate = tx
            .select({ id: actionItems.id })
            .from(actionItems)
            .where(eq(actionItems.fingerprint, fingerprint))
            .limit(1)
            .get();
          if (duplicate) conflict("正式行动项已存在，请刷新候选后处理");
          const created = tx
            .insert(actionItems)
            .values({
              customerGroupId: candidate.customerGroupId,
              sourceVisitId: candidate.sourceVisitId,
              sourceSummaryId: candidate.sourceSummaryId,
              fingerprint,
              content: payload.content,
              owner: payload.owner,
              dueDate: payload.dueDate,
              status: "open",
              statusSource: "human",
              priority: payload.suggestedPriority ?? "normal",
              sourceType: "accepted_ai_candidate",
              sourceRefId: candidate.id,
              createdBy: ctx.user.id,
              proposedAssigneeRole: payload.suggestedRole,
              proposedPriority: payload.suggestedPriority,
              assignmentProposalReason: payload.suggestionReason,
              proposedEvidence: candidate.evidenceQuote,
              evidenceQuote: candidate.evidenceQuote,
              evidenceStart: candidate.evidenceStart,
              evidenceEnd: candidate.evidenceEnd,
              confirmedBy: ctx.user.id,
              confirmedAt: now,
            })
            .returning({ id: actionItems.id })
            .get();
          actionItemId = created.id;
          tx.insert(actionItemEvents)
            .values({
              actionItemId,
              eventType: "created_from_accepted_candidate",
              oldValueJson: null,
              newValueJson: { candidateId: candidate.id },
              createdBy: ctx.user.id,
            })
            .run();
        } else if (candidate.operation === "attach_evidence") {
          if (candidate.targetEntityId == null) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "候选缺少目标行动项" });
          }
          const target = tx
            .select()
            .from(actionItems)
            .where(eq(actionItems.id, candidate.targetEntityId))
            .limit(1)
            .get();
          if (!target || target.customerGroupId !== candidate.customerGroupId) {
            throw new TRPCError({ code: "NOT_FOUND", message: "目标行动项不存在" });
          }
          tx.update(actionItems)
            .set({
              ...buildAttachEvidenceUpdate({
                evidenceQuote: candidate.evidenceQuote,
                evidenceStart: candidate.evidenceStart,
                evidenceEnd: candidate.evidenceEnd,
                sourceSummaryId: candidate.sourceSummaryId,
                payload,
                now,
              }),
              version: sql`${actionItems.version} + 1`,
            })
            .where(eq(actionItems.id, target.id))
            .run();
          actionItemId = target.id;
          tx.insert(actionItemEvents)
            .values({
              actionItemId,
              eventType: "candidate_evidence_attached",
              oldValueJson: { evidenceQuote: target.evidenceQuote },
              newValueJson: { candidateId: candidate.id },
              createdBy: ctx.user.id,
            })
            .run();
        } else {
          throw new TRPCError({ code: "BAD_REQUEST", message: "候选操作不受支持" });
        }

        const result = tx
          .update(extractionCandidates)
          .set({
            payloadJson: payload as unknown as Record<string, unknown>,
            reviewedBy: ctx.user.id,
            reviewedAt: now,
            reviewReason: input.editedPayload ? "edited_before_accept" : null,
            acceptedEntityType: "action_item",
            acceptedEntityId: actionItemId,
            status: "accepted",
            version: sql`${extractionCandidates.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(extractionCandidates.id, candidate.id),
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
            entityId: candidate.id,
            action: "candidate.accepted",
            beforeJson: { status: "pending", version: candidate.version },
            afterJson: { status: "accepted", actionItemId, edited: !!input.editedPayload },
            source: "ai_accept",
          })
          .run();
        return { success: true as const, actionItemId };
      });
    }),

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

