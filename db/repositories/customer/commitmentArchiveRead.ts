import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppTransaction } from "../../../api/queries/connection";
import { actionItemEvents, actionItems, extractionCandidates } from "../../schema";

export function readCustomerCommitmentRowsIn(tx: AppTransaction, groupId: number) {
  const items = tx.select().from(actionItems).where(eq(actionItems.customerGroupId, groupId))
    .orderBy(asc(actionItems.id)).all();
  const candidates = tx.select().from(extractionCandidates).where(and(
    eq(extractionCandidates.customerGroupId, groupId),
    eq(extractionCandidates.candidateType, "action_item"),
    eq(extractionCandidates.status, "accepted"),
    eq(extractionCandidates.acceptedEntityType, "action_item"),
  )).orderBy(asc(extractionCandidates.id)).all();
  const changes = tx.select({
    itemId: actionItemEvents.actionItemId,
    eventType: actionItemEvents.eventType,
    value: actionItemEvents.newValueJson,
    createdBy: actionItemEvents.createdBy,
    createdAt: actionItemEvents.createdAt,
  }).from(actionItemEvents).innerJoin(actionItems, eq(actionItems.id, actionItemEvents.actionItemId))
    .where(and(eq(actionItems.customerGroupId, groupId), inArray(actionItemEvents.eventType, [
      "created_from_accepted_candidate", "candidate_evidence_attached", "candidate_accepted_update",
    ]))).orderBy(asc(actionItemEvents.id)).all();
  return { items, candidates, changes };
}

export type CommitmentArchiveRows = ReturnType<typeof readCustomerCommitmentRowsIn>;

export function readCommitmentSourceCandidatesIn(tx: AppTransaction, groupId: number, visitId: number, summaryId: number) {
  return tx.select().from(extractionCandidates).where(and(
    eq(extractionCandidates.customerGroupId, groupId), eq(extractionCandidates.sourceVisitId, visitId),
    eq(extractionCandidates.sourceSummaryId, summaryId), eq(extractionCandidates.candidateType, "action_item"),
  )).all();
}
