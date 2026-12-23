import { TRPCError } from "@trpc/server";
import type { AppTransaction } from "../../queries/connection";
import type { ConfirmedCommitmentsInput, CustomerCommitmentRecord, CustomerCommitmentSnapshot } from "@contracts/customerConfirmedCommitments";
import { readCommitmentArchiveIn } from "@db/repositories/customer/confirmedCommitments";
import { withVisitMaterialTransaction } from "@db/repositories/customer/visitMaterialRuns";
import type { CustomerActor } from "../../services/customerPolicy";
import { canManageTask } from "../../services/actionItemPolicy";
import { makeActionItemFingerprint, normalizeActionItemContent } from "../../services/candidateDedupe";
import { commitmentSnapshotVersion } from "../../core/customer/commitmentSnapshot";
import { requireMasterReadIn } from "./masterRead";
import { readMaterialResultIn } from "./visitMaterialOrganization";

export function readConfirmedCommitments(actor: CustomerActor, input: ConfirmedCommitmentsInput): CustomerCommitmentSnapshot {
  return withVisitMaterialTransaction(tx => readConfirmedCommitmentsIn(tx, actor, input));
}

export function readConfirmedCommitmentsIn(
  tx: AppTransaction, actor: CustomerActor, input: ConfirmedCommitmentsInput,
): CustomerCommitmentSnapshot {
  const { result } = readMaterialResultIn(tx, actor, input);
  const canWrite = requireMasterReadIn(actor, input.customerGroupId, tx);
  const archive = readCommitmentArchiveIn(tx, input.customerGroupId);
  const accepted = new Map(archive.accepted.map(candidate => [candidate.id, candidate]));
  const latestEvents = new Map<number, number | null>();
  for (const event of archive.evidenceEvents) {
    if (!latestEvents.has(event.itemId)) {
      latestEvents.set(event.itemId, typeof event.value?.candidateId === "number" ? event.value.candidateId : null);
    }
  }
  const items: CustomerCommitmentRecord[] = archive.items.map(item => {
    const origin = item.sourceRefId == null ? undefined : accepted.get(item.sourceRefId);
    const originAccepted = item.sourceType === "accepted_ai_candidate" && origin?.operation === "create"
      && origin.acceptedEntityId === item.id && origin.sourceVisitId === item.sourceVisitId
      && origin.sourceSummaryId === item.sourceSummaryId;
    const evidence = accepted.get(latestEvents.get(item.id) ?? -1);
    const evidenceAccepted = evidence?.operation === "attach_evidence" && evidence.targetEntityId === item.id
      && evidence.acceptedEntityId === item.id && evidence.evidenceQuote === item.evidenceQuote
      && evidence.evidenceStart === item.evidenceStart && evidence.evidenceEnd === item.evidenceEnd;
    const currentSource = evidenceAccepted ? evidence : originAccepted && origin.evidenceQuote === item.evidenceQuote
      && origin.evidenceStart === item.evidenceStart && origin.evidenceEnd === item.evidenceEnd ? origin : null;
    return {
      id: item.id, version: item.version, customerGroupId: item.customerGroupId,
      sourceVisitId: item.sourceVisitId, sourceSummaryId: item.sourceSummaryId, sourceType: item.sourceType,
      confirmation: originAccepted ? "accepted" : item.sourceType === "milestone" ? "system" : "unverified",
      value: { category: "commitment", content: item.content, owner: item.owner, dueDate: item.dueDate },
      canUpdate: canWrite && canManageTask(actor, item),
      originCandidateId: originAccepted ? origin.id : null,
      latestEvidenceCandidateId: evidenceAccepted ? evidence.id : null,
      evidenceSource: currentSource ? {
        candidateId: currentSource.id, sourceVisitId: currentSource.sourceVisitId, sourceSummaryId: currentSource.sourceSummaryId,
      } : null,
    };
  });
  const current = input.currentCandidates ?? result.candidates.filter(candidate => candidate.category === "commitment")
    .map(candidate => ({ candidateId: candidate.id, candidateVersion: result.analysisVersion, value: candidate }));
  const originalTargets = new Map<string, number | null>((["customer", "us"] as const).flatMap(owner => {
    const entries = owner === "customer" ? result.generatedSummary.commitments.byCustomer : result.generatedSummary.commitments.byUs;
    return entries.map((entry, index) => [`commitment:${owner}:${index}`, entry.existingItemId] as const);
  }));
  const unverifiedIds = new Set(items.filter(item => item.confirmation === "unverified").map(item => item.id));
  const relatedHistory = current.map(candidate => {
    if (candidate.candidateVersion !== result.analysisVersion
      || result.candidates.filter(original => original.id === candidate.candidateId && original.category === "commitment").length !== 1) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "候选与固定分析版本不一致" });
    }
    const fingerprint = makeActionItemFingerprint({ groupId: input.customerGroupId, ...candidate.value });
    const content = normalizeActionItemContent(candidate.value.content);
    const related = archive.items.filter(item => unverifiedIds.has(item.id)
      && (item.id === originalTargets.get(candidate.candidateId) || item.fingerprint === fingerprint
        || (content.length > 0 && normalizeActionItemContent(item.content) === content)));
    return {
      candidateId: candidate.candidateId,
      itemIds: related.map(item => item.id),
      fingerprintCollisionIds: archive.items.filter(item => item.fingerprint === fingerprint).map(item => item.id),
    };
  });
  return {
    customerGroupId: input.customerGroupId, visitId: input.visitId, batchId: input.batchId,
    version: input.version, taskId: input.taskId, summaryId: input.summaryId,
    analysisVersion: result.analysisVersion, archiveSnapshotVersion: commitmentSnapshotVersion(input.customerGroupId, items),
    canReview: result.canReview, canWrite, items, relatedHistory,
  };
}
