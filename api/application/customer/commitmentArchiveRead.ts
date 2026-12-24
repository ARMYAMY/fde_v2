import { TRPCError } from "@trpc/server";
import { ActionItemCandidatePayloadSchema } from "@contracts/visitAnalysis";
import type {
  CommitmentArchiveChange, CommitmentArchiveFacts, CommitmentArchiveSource,
  CommitmentSourceInput, CommitmentSourceResult, CommitmentSourceUnavailableReason,
  CustomerCommitmentArchive, CustomerCommitmentArchiveInput,
} from "@contracts/customerCommitmentArchive";
import type { VisitAnalysisCandidate } from "@contracts/visitAnalysisHistory";
import { visitMaterialResultInput, type VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { readCommitmentSourceCandidatesIn, readCustomerCommitmentRowsIn, type CommitmentArchiveRows } from "@db/repositories/customer/commitmentArchiveRead";
import { hasVisitAnalysisHistoryTable } from "@db/repositories/customer/visitAnalysisHistory";
import {
  hasVisitMaterialOrganizationSchema, listVisitMaterialRuns, readRegisteredVisitMaterial,
  readVisitMaterialAccess, withVisitMaterialTransaction,
} from "@db/repositories/customer/visitMaterialRuns";
import { locateVisitAnalysisCitation } from "../../../domain/customer/visitAnalysisHistory";
import type { AppTransaction } from "../../queries/connection";
import type { CustomerActor } from "../../services/customerPolicy";
import { canReadRawDataFor } from "../../services/visitAccessPolicy";
import { requireMasterReadIn } from "./masterRead";
import { readMaterialResultIn } from "./visitMaterialOrganization";

type Candidate = CommitmentArchiveRows["candidates"][number];
type Item = CommitmentArchiveRows["items"][number];

function originCandidate(item: Item, candidates: Candidate[]) {
  return candidates.find(candidate => item.sourceType === "accepted_ai_candidate"
    && candidate.id === item.sourceRefId && candidate.operation === "create"
    && candidate.acceptedEntityId === item.id && candidate.sourceVisitId === item.sourceVisitId
    && candidate.sourceSummaryId === item.sourceSummaryId);
}

function unavailable(candidateId: number, reason: CommitmentSourceUnavailableReason) {
  return { candidateId, status: "unavailable" as const, reason };
}

function sourceReference(tx: AppTransaction, actor: CustomerActor, groupId: number, candidate: Candidate):
  | { status: "available"; ref: VisitMaterialResultReference; result: ReturnType<typeof readMaterialResultIn>["result"] }
  | { status: "unavailable"; reason: CommitmentSourceUnavailableReason } {
  const { visit, assignments } = readVisitMaterialAccess(tx, candidate.sourceVisitId);
  if (!visit || visit.source === "deleted" || visit.customerGroupId !== groupId) {
    return { status: "unavailable", reason: "source_missing" };
  }
  if (!canReadRawDataFor(actor, { creatorUserId: visit.creatorUserId, assignedUserIds: assignments.map(row => row.userId) })) {
    return { status: "unavailable", reason: "forbidden" };
  }
  if (!hasVisitMaterialOrganizationSchema() || !hasVisitAnalysisHistoryTable()) {
    return { status: "unavailable", reason: "fixed_result_missing" };
  }
  const runs = listVisitMaterialRuns(tx, candidate.sourceVisitId).filter(run =>
    run.customerGroupId === groupId && run.status === "done" && run.resultId === candidate.sourceSummaryId);
  if (runs.length !== 1) return { status: "unavailable", reason: "fixed_result_missing" };
  const run = runs[0];
  const ref = {
    customerGroupId: groupId, visitId: candidate.sourceVisitId, batchId: run.batchId,
    version: run.version, taskId: run.taskId, summaryId: candidate.sourceSummaryId,
  };
  try {
    return { status: "available", ref, result: readMaterialResultIn(tx, actor, ref).result };
  } catch (error) {
    if (error instanceof TRPCError && (error.code === "NOT_FOUND" || error.code === "PRECONDITION_FAILED")) {
      return { status: "unavailable", reason: "fixed_result_missing" };
    }
    throw error;
  }
}

function facts(value: unknown): CommitmentArchiveFacts | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.content !== "string" || typeof row.owner !== "string"
    || !(row.dueDate === null || typeof row.dueDate === "string")) return null;
  return { content: row.content, owner: row.owner, dueDate: row.dueDate };
}

function itemChanges(itemId: number, candidates: Candidate[], rows: CommitmentArchiveRows["changes"]): CommitmentArchiveChange[] {
  const acceptedIds = new Set(candidates.map(candidate => candidate.id));
  return rows.filter(row => row.itemId === itemId && typeof row.value?.candidateId === "number"
    && acceptedIds.has(row.value.candidateId)).map(row => ({
    candidateId: row.value!.candidateId as number,
    decision: typeof row.value?.decision === "string" ? row.value.decision : "accepted",
    before: facts(row.value?.before), after: facts(row.value?.after),
    createdBy: row.createdBy, createdAt: row.createdAt,
  }));
}

function acceptedSourceEvent(itemId: number, candidate: Candidate, ref: VisitMaterialResultReference, rows: CommitmentArchiveRows["changes"]) {
  const events = rows.filter(row => {
    if (row.itemId !== itemId || row.value?.candidateId !== candidate.id || row.createdBy !== candidate.reviewedBy) return false;
    const decision = row.value.decision;
    const eventType = decision === "create" ? "created_from_accepted_candidate"
      : decision === "update" ? "candidate_accepted_update"
        : decision === "attach_evidence" ? "candidate_evidence_attached" : null;
    if (row.eventType !== eventType) return false;
    const parsed = visitMaterialResultInput.safeParse(row.value.ref);
    return parsed.success && parsed.data.customerGroupId === ref.customerGroupId
      && parsed.data.visitId === ref.visitId && parsed.data.batchId === ref.batchId
      && parsed.data.version === ref.version && parsed.data.taskId === ref.taskId && parsed.data.summaryId === ref.summaryId;
  });
  if (events.length !== 1) return null;
  const value = events[0].value!;
  return {
    operation: value.decision as string,
    snapshotCandidateId: typeof value.snapshotCandidateId === "string" ? value.snapshotCandidateId : null,
  };
}

export function readCustomerCommitmentArchive(actor: CustomerActor, input: CustomerCommitmentArchiveInput): CustomerCommitmentArchive {
  return withVisitMaterialTransaction(tx => {
    requireMasterReadIn(actor, input.groupId, tx);
    const rows = readCustomerCommitmentRowsIn(tx, input.groupId);
    const items: CustomerCommitmentArchive["items"] = [];
    let unverifiedCount = 0;
    let systemCount = 0;
    for (const item of rows.items) {
      const origin = originCandidate(item, rows.candidates);
      if (!origin) {
        if (item.sourceType === "milestone") systemCount += 1;
        else unverifiedCount += 1;
        continue;
      }
      const candidates = rows.candidates.filter(candidate => candidate.acceptedEntityId === item.id);
      const sources: CommitmentArchiveSource[] = candidates.map(candidate => {
        const source = sourceReference(tx, actor, input.groupId, candidate);
        if (source.status === "unavailable") return unavailable(candidate.id, source.reason);
        const event = acceptedSourceEvent(item.id, candidate, source.ref, rows.changes);
        return {
          candidateId: candidate.id, status: "available", decision: "accepted", operation: event?.operation ?? candidate.operation,
          reviewedBy: candidate.reviewedBy, reviewedAt: candidate.reviewedAt, ref: source.ref,
        };
      });
      items.push({
        id: item.id, version: item.version, content: item.content, owner: item.owner, dueDate: item.dueDate,
        status: item.status, priority: item.priority, adoptedBy: origin.reviewedBy, adoptedAt: origin.reviewedAt,
        sources, changes: itemChanges(item.id, candidates, rows.changes),
      });
    }
    return { groupId: input.groupId, items, unverifiedCount, systemCount };
  });
}

function originalCandidate(result: ReturnType<typeof readMaterialResultIn>["result"], candidate: Candidate,
  sourceCandidates: Candidate[], snapshotCandidateId: string | null) {
  const bindings = result.candidateBindings;
  if (bindings) {
    const bound = result.candidates.filter(entry => bindings[entry.id] === candidate.id);
    return bound.length === 1 && bound[0].category === "commitment" ? bound[0] : null;
  }
  if (snapshotCandidateId !== null) {
    const bound = result.candidates.filter(entry => entry.id === snapshotCandidateId);
    return bound.length === 1 && bound[0].category === "commitment" ? bound[0] : null;
  }
  const payload = ActionItemCandidatePayloadSchema.safeParse(candidate.payloadJson);
  if (!payload.success) return null;
  const matches = result.candidates.filter(entry => entry.category === "commitment"
    && entry.content === payload.data.content && entry.owner === payload.data.owner && entry.dueDate === payload.data.dueDate
    && entry.evidence?.quote === candidate.evidenceQuote && entry.evidence.start === candidate.evidenceStart
    && entry.evidence.end === candidate.evidenceEnd);
  if (matches.length !== 1) return null;
  const original = matches[0];
  const evidence = original.evidence;
  if (!evidence) return null;
  const matchingSources = sourceCandidates.filter(row => {
    const value = ActionItemCandidatePayloadSchema.safeParse(row.payloadJson);
    return value.success && original.category === "commitment"
      && value.data.content === original.content && value.data.owner === original.owner && value.data.dueDate === original.dueDate
      && row.evidenceQuote === evidence.quote && row.evidenceStart === evidence.start
      && row.evidenceEnd === evidence.end;
  });
  return matchingSources.length === 1 && matchingSources[0].id === candidate.id ? original : null;
}

export function readCommitmentSource(actor: CustomerActor, input: CommitmentSourceInput): CommitmentSourceResult {
  return withVisitMaterialTransaction(tx => {
    requireMasterReadIn(actor, input.groupId, tx);
    const rows = readCustomerCommitmentRowsIn(tx, input.groupId);
    const item = rows.items.find(row => row.id === input.itemId);
    const candidate = rows.candidates.find(row => row.id === input.candidateId && row.acceptedEntityId === input.itemId);
    if (!item || !originCandidate(item, rows.candidates) || !candidate) {
      throw new TRPCError({ code: "NOT_FOUND", message: "该客户承诺下没有这条已采用来源" });
    }
    const source = sourceReference(tx, actor, input.groupId, candidate);
    if (source.status === "unavailable") return unavailable(candidate.id, source.reason);
    const result = source.result;
    const sourceCandidates = readCommitmentSourceCandidatesIn(tx, input.groupId, candidate.sourceVisitId, candidate.sourceSummaryId);
    const event = acceptedSourceEvent(item.id, candidate, source.ref, rows.changes);
    const original: VisitAnalysisCandidate | null = originalCandidate(result, candidate, sourceCandidates, event?.snapshotCandidateId ?? null);
    const material = readRegisteredVisitMaterial(tx, source.ref);
    if (!material) return unavailable(candidate.id, "fixed_result_missing");
    const citation = original?.evidence;
    const located = citation ? locateVisitAnalysisCitation(material, citation.quote) : null;
    if (!citation || citation.materialVersion !== source.ref.version || !located
      || located.start !== citation.start || located.end !== citation.end
      || candidate.evidenceQuote !== citation.quote || candidate.evidenceStart !== citation.start || candidate.evidenceEnd !== citation.end) {
      return unavailable(candidate.id, "citation_unavailable");
    }
    return {
      candidateId: candidate.id, status: "available", ref: source.ref, analysisVersion: result.analysisVersion,
      citation, material: { version: material.version, content: material.content, fileName: material.fileName, participants: material.participants },
      generatedSummary: result.generatedSummary,
    };
  });
}
