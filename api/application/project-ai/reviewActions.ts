import { TRPCError } from "@trpc/server";
import {
  readRejectionCandidate,
  rejectPendingCandidate,
  type EvidenceAttachment,
  type RunReviewTransaction,
} from "../../../db/repositories/project-ai/reviewRepository";

export function attachCandidateEvidence(
  input: EvidenceAttachment,
  transact: RunReviewTransaction
) {
  return transact(tx => {
    if (!tx.attachmentTargetExists(input))
      throw new Error("要关联的正式对象不存在或不属于该项目");
    if (input.entityType === "requirement" || input.entityType === "decision") {
      tx.addEvidence(
        input.entityType,
        input.entityId,
        input.payload.sourceDocumentId,
        input.actorId
      );
    }
    const nextRevision = tx.recordAttachment(input);
    tx.markEvidenceAttached(input);
    tx.enqueueSummary(nextRevision, input.actorId);
    return { entityType: input.entityType, entityId: input.entityId, nextRevision };
  });
}

export async function rejectCandidate(
  input: { candidateId: number; expectedVersion: number; reason: string },
  actorId: number,
  authorize: (projectId: number) => Promise<unknown>
) {
  const rows = await readRejectionCandidate(input.candidateId);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
  await authorize(rows[0].projectId);
  const result = await rejectPendingCandidate(input, actorId);
  if (result.changes !== 1)
    throw new TRPCError({ code: "CONFLICT", message: "候选已被其他人处理" });
  return { ok: true };
}
