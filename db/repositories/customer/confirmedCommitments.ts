import { and, desc, eq } from "drizzle-orm";
import type { AppTransaction } from "../../../api/queries/connection";
import { actionItemEvents, actionItems, extractionCandidates } from "../../schema";

export function readCommitmentArchiveIn(tx: AppTransaction, customerGroupId: number) {
  const items = tx.select().from(actionItems)
    .where(eq(actionItems.customerGroupId, customerGroupId)).orderBy(actionItems.id).all();
  const accepted = tx.select().from(extractionCandidates).where(and(
    eq(extractionCandidates.customerGroupId, customerGroupId),
    eq(extractionCandidates.candidateType, "action_item"),
    eq(extractionCandidates.status, "accepted"),
    eq(extractionCandidates.acceptedEntityType, "action_item"),
  )).all();
  const evidenceEvents = tx.select({
    itemId: actionItemEvents.actionItemId,
    value: actionItemEvents.newValueJson,
  }).from(actionItemEvents).innerJoin(actionItems, eq(actionItems.id, actionItemEvents.actionItemId))
    .where(and(eq(actionItems.customerGroupId, customerGroupId), eq(actionItemEvents.eventType, "candidate_evidence_attached")))
    .orderBy(desc(actionItemEvents.id)).all();
  return { items, accepted, evidenceEvents };
}
