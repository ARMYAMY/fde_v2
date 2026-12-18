import { and, desc, eq, sql } from "drizzle-orm";
import { getSqliteClient, type AppTransaction } from "../../../api/queries/connection";
import type { ActionItemCandidatePayload } from "@contracts/visitAnalysis";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { actionItemEvents, actionItems, analysisTasks, auditLogs, extractionCandidates, users } from "../../schema";
import { visitMaterialRuns } from "./visitMaterialSchema";
import { buildAttachEvidenceUpdate } from "../../../api/services/candidateAcceptance";

export type ExtractionCandidate = typeof extractionCandidates.$inferSelect;
export type AcceptedActionItem = typeof actionItems.$inferSelect;

export function currentCommitmentActorIn(tx: AppTransaction, id: number) {
  return tx.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
}

export function fixedCandidatesIn(tx: AppTransaction, ref: VisitMaterialResultReference) {
  return tx.select().from(extractionCandidates).where(and(
    eq(extractionCandidates.customerGroupId, ref.customerGroupId), eq(extractionCandidates.sourceVisitId, ref.visitId),
    eq(extractionCandidates.sourceSummaryId, ref.summaryId), eq(extractionCandidates.candidateType, "action_item"),
  )).orderBy(extractionCandidates.id).all();
}

export function candidateByIdIn(tx: AppTransaction, id: number) {
  return tx.select().from(extractionCandidates).where(eq(extractionCandidates.id, id)).get();
}

export function hasMaterialResultBindingIn(tx: AppTransaction, candidate: ExtractionCandidate) {
  const table = getSqliteClient().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_visit_material_runs'").get();
  if (!table) return false;
  return !!tx.select({ taskId: visitMaterialRuns.taskId }).from(visitMaterialRuns)
    .innerJoin(analysisTasks, eq(analysisTasks.id, visitMaterialRuns.taskId)).where(and(
      eq(visitMaterialRuns.visitId, candidate.sourceVisitId), eq(analysisTasks.resultId, candidate.sourceSummaryId),
    )).get();
}

export function actionItemByIdIn(tx: AppTransaction, id: number) {
  return tx.select().from(actionItems).where(eq(actionItems.id, id)).get();
}

export function groupActionItemsIn(tx: AppTransaction, groupId: number) {
  return tx.select().from(actionItems).where(eq(actionItems.customerGroupId, groupId)).all();
}

export function acceptanceReceiptIn(tx: AppTransaction, actorId: number, summaryId: number, digest: string) {
  return tx.select({ receipt: auditLogs.afterJson }).from(auditLogs).where(and(
    eq(auditLogs.actorUserId, actorId), eq(auditLogs.entityType, "visit_summary"),
    eq(auditLogs.entityId, summaryId), eq(auditLogs.action, "commitments.reviewed"),
    sql`json_extract(${auditLogs.afterJson}, '$.digest') = ${digest}`,
  )).get()?.receipt;
}

export function deferredUnmappedIn(tx: AppTransaction, summaryId: number) {
  return tx.select({ decision: auditLogs.afterJson }).from(auditLogs).where(and(
    eq(auditLogs.entityType, "visit_summary"), eq(auditLogs.entityId, summaryId),
    eq(auditLogs.action, "commitment.deferred_unmapped"),
  )).orderBy(desc(auditLogs.id)).all();
}

export function recordedCandidateBindingsIn(tx: AppTransaction, ref: VisitMaterialResultReference) {
  return tx.select({ candidateId: auditLogs.entityId, binding: auditLogs.afterJson }).from(auditLogs).where(and(
    eq(auditLogs.entityType, "extraction_candidate"), eq(auditLogs.action, "candidate.accepted"),
    sql`json_extract(${auditLogs.afterJson}, '$.ref.summaryId') = ${ref.summaryId}`,
    sql`json_extract(${auditLogs.afterJson}, '$.ref.visitId') = ${ref.visitId}`,
    sql`json_extract(${auditLogs.afterJson}, '$.ref.customerGroupId') = ${ref.customerGroupId}`,
    sql`json_extract(${auditLogs.afterJson}, '$.ref.batchId') = ${ref.batchId}`,
    sql`json_extract(${auditLogs.afterJson}, '$.ref.version') = ${ref.version}`,
    sql`json_extract(${auditLogs.afterJson}, '$.ref.taskId') = ${ref.taskId}`,
  )).all();
}

export function writeCommitmentAuditIn(tx: AppTransaction, row: typeof auditLogs.$inferInsert) {
  tx.insert(auditLogs).values(row).run();
}

export function createAcceptedCommitmentIn(tx: AppTransaction, actorId: number, candidate: ExtractionCandidate,
  payload: ActionItemCandidatePayload, fingerprint: string, now: Date) {
  return tx.insert(actionItems).values({
    customerGroupId: candidate.customerGroupId, sourceVisitId: candidate.sourceVisitId,
    sourceSummaryId: candidate.sourceSummaryId, fingerprint,
    content: payload.content, owner: payload.owner, dueDate: payload.dueDate, status: "open", statusSource: "human",
    priority: payload.suggestedPriority ?? "normal", sourceType: "accepted_ai_candidate", sourceRefId: candidate.id,
    createdBy: actorId, proposedAssigneeRole: payload.suggestedRole, proposedPriority: payload.suggestedPriority,
    assignmentProposalReason: payload.suggestionReason, proposedEvidence: candidate.evidenceQuote,
    evidenceQuote: candidate.evidenceQuote, evidenceStart: candidate.evidenceStart, evidenceEnd: candidate.evidenceEnd,
    confirmedBy: actorId, confirmedAt: now,
  }).returning().get();
}

export function attachCommitmentEvidenceIn(tx: AppTransaction, candidate: ExtractionCandidate,
  target: AcceptedActionItem, payload: ActionItemCandidatePayload, now: Date) {
  return tx.update(actionItems).set({
    ...buildAttachEvidenceUpdate({ evidenceQuote: candidate.evidenceQuote, evidenceStart: candidate.evidenceStart,
      evidenceEnd: candidate.evidenceEnd, sourceSummaryId: candidate.sourceSummaryId, payload, now }),
    version: sql`${actionItems.version} + 1`,
  }).where(and(eq(actionItems.id, target.id), eq(actionItems.version, target.version))).returning().get();
}

export function decideCommitmentCandidateIn(tx: AppTransaction, candidate: ExtractionCandidate, input: {
  actorId: number; payload: ActionItemCandidatePayload; actionItemId: number | null; defer: boolean; now: Date;
}) {
  return tx.update(extractionCandidates).set({
    payloadJson: input.defer ? candidate.payloadJson : input.payload as unknown as Record<string, unknown>,
    reviewedBy: input.actorId, reviewedAt: input.now,
    reviewReason: input.defer ? "deferred" : "fixed_result_accepted", status: input.defer ? "pending" : "accepted",
    acceptedEntityType: input.defer ? null : "action_item", acceptedEntityId: input.actionItemId,
    version: sql`${extractionCandidates.version} + 1`, updatedAt: input.now,
  }).where(and(eq(extractionCandidates.id, candidate.id), eq(extractionCandidates.status, "pending"),
    eq(extractionCandidates.version, candidate.version))).returning().get();
}

export function commitmentEventIn(tx: AppTransaction, row: typeof actionItemEvents.$inferInsert) {
  tx.insert(actionItemEvents).values(row).run();
}
