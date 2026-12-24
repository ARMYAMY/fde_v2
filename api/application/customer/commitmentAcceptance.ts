import { TRPCError } from "@trpc/server";
import { assertUnmaskedGroupWrite } from "./contactPrivacyProjection";
import { ActionItemCandidatePayloadSchema } from "@contracts/visitAnalysis";
import type { ActionItemCandidatePayload } from "@contracts/visitAnalysis";
import { commitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import type { CommitmentReviewInput, CommitmentReviewDecision } from "@contracts/customerConfirmedCommitments";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import type { AppTransaction } from "../../queries/connection";
import { canEditGroupChildIn, type CustomerActor } from "../../services/customerPolicy";
import { canReadRawDataFor, canReviewVisitFor } from "../../services/visitAccessPolicy";
import { canManageTask } from "../../services/actionItemPolicy";
import { makeActionItemFingerprint, normalizeActionItemContent } from "../../services/candidateDedupe";
import { commitmentReviewDigest } from "../../core/customer/materialIdentity";
import { locateVisitAnalysisCitation } from "../../../domain/customer/visitAnalysisHistory";
import { commitmentPayload, commitmentSlot, matchesCommitmentUpdateTarget, matchesOriginalCommitment,
  preservesReviewSources, validCommitmentDate } from "../../../domain/customer/commitmentAcceptance";
import {
  acceptanceReceiptIn, actionItemByIdIn, attachCommitmentEvidenceIn, candidateByIdIn, commitmentEventIn,
  createAcceptedCommitmentIn, currentCommitmentActorIn, decideCommitmentCandidateIn, deferredUnmappedIn,
  fixedCandidatesIn, groupActionItemsIn, hasMaterialResultBindingIn, recordedCandidateBindingsIn, writeCommitmentAuditIn,
} from "@db/repositories/customer/commitmentAcceptance";
import type { ExtractionCandidate, AcceptedActionItem } from "@db/repositories/customer/commitmentAcceptance";
import { listVisitMaterialRuns, readRegisteredVisitMaterial, readVisitMaterialAccess,
  updateVisitMaterialReview, withVisitMaterialTransaction } from "@db/repositories/customer/visitMaterialRuns";
import { hasVisitAnalysisHistoryTable, readVisitAnalysisSnapshotIn } from "@db/repositories/customer/visitAnalysisHistory";
import { readMaterialResultIn } from "./visitMaterialOrganization";
import { readConfirmedCommitmentsIn } from "./confirmedCommitments";
import { updateActionItemDetailsIn } from "./actionItemDetails";

type FixedResult = ReturnType<typeof readMaterialResultIn>["result"];
export type DecisionResult = { candidateId: string; operation: CommitmentReviewDecision["operation"];
  extractionCandidateId: number | null; version: number | null; actionItemId: number | null };
export type ReviewReceipt = { success: true; summaryId: number; reviewToken: string; decisions: DecisionResult[] };

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

function activeActor(tx: AppTransaction, actor: CustomerActor): CustomerActor {
  const current = currentCommitmentActorIn(tx, actor.id);
  if (!current || current.status !== "approved") throw new TRPCError({ code: "FORBIDDEN", message: "当前账号已无操作资格" });
  return current;
}

function requireWrite(tx: AppTransaction, actor: CustomerActor, groupId: number) {
  if (!canEditGroupChildIn(actor, groupId, tx)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权更新该客户的累计承诺" });
  }
}

function matchingBindings(tx: AppTransaction, ref: VisitMaterialResultReference, result: FixedResult, rows: ExtractionCandidate[], allowLegacy = false) {
  const bindings = new Map<string, ExtractionCandidate | null>();
  const recorded = recordedCandidateBindingsIn(tx, ref);
  for (const candidate of result.candidates.filter(item => item.category === "commitment")) {
    const explicit = result.candidateBindings?.[candidate.id];
    let matches: ExtractionCandidate[];
    if (result.candidateBindings || !allowLegacy) {
      matches = explicit == null || Object.values(result.candidateBindings ?? {}).filter(id => id === explicit).length !== 1
        ? [] : rows.filter(row => row.id === explicit
        && !!candidate.evidence && row.evidenceQuote === candidate.evidence.quote
        && row.evidenceStart === candidate.evidence.start && row.evidenceEnd === candidate.evidence.end);
    } else {
      const original = commitmentPayload(result.generatedSummary, candidate.id);
      const associations = recorded.filter(row => row.binding?.snapshotCandidateId === candidate.id);
      matches = rows.filter(row => {
        const parsed = ActionItemCandidatePayloadSchema.safeParse(row.payloadJson);
        const associated = associations.length === 1 && associations[0].candidateId === row.id;
        return !!candidate.evidence && parsed.success && (associated || JSON.stringify(parsed.data) === JSON.stringify(original))
          && row.evidenceQuote === candidate.evidence.quote && row.evidenceStart === candidate.evidence.start
          && row.evidenceEnd === candidate.evidence.end;
      });
    }
    bindings.set(candidate.id, matches.length === 1 ? matches[0] : null);
  }
  if (!allowLegacy) {
    for (const [id, row] of bindings) {
      if (row?.status === "accepted" && (row.acceptedEntityType !== "action_item" || row.acceptedEntityId == null
        || actionItemByIdIn(tx, row.acceptedEntityId)?.customerGroupId !== ref.customerGroupId)) bindings.set(id, null);
    }
  }
  const counts = new Map<number, number>();
  for (const row of bindings.values()) if (row) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  for (const [id, row] of bindings) if (row && counts.get(row.id) !== 1) bindings.set(id, null);
  return bindings;
}

function bindingReason(result: FixedResult, candidateId: string, row: ExtractionCandidate | null) {
  const explicit = result.candidateBindings?.[candidateId];
  if (explicit == null) return "candidate_binding_missing" as const;
  if (Object.values(result.candidateBindings ?? {}).filter(id => id === explicit).length !== 1) {
    return "candidate_binding_ambiguous" as const;
  }
  return row ? null : "candidate_binding_invalid" as const;
}

// Read inside the caller's synchronous transaction. Only explicit fixed identities
// are returned by default, so a joint adopter never guesses an already adopted row.
function materialCandidatesIn(tx: AppTransaction, actor: CustomerActor,
  ref: VisitMaterialResultReference, allowLegacy = false) {
  const currentActor = activeActor(tx, actor);
  const { result } = readMaterialResultIn(tx, currentActor, ref);
  const rows = fixedCandidatesIn(tx, ref);
  const fixedBindings = matchingBindings(tx, ref, result, rows);
  const bindings = allowLegacy ? matchingBindings(tx, ref, result, rows, true) : fixedBindings;
  const deferred = new Set(deferredUnmappedIn(tx, ref.summaryId).map(row => row.decision?.candidateId));
  return { items: [...bindings].map(([candidateId, row]) => ({
    candidateId, extractionCandidateId: row?.id ?? null, version: row?.version ?? null,
    operation: row?.operation ?? null, targetEntityId: row?.targetEntityId ?? null,
    hasFixedBinding: row !== null && fixedBindings.get(candidateId)?.id === row.id,
    status: row?.status ?? "unmapped", decision: row?.reviewReason === "deferred" || ((!row || row.status === "pending") && deferred.has(candidateId)) ? "defer" : null,
    acceptedEntityId: row?.acceptedEntityId ?? null, reason: allowLegacy && !result.candidateBindings && row ? null : bindingReason(result, candidateId, row),
  })) };
}

export function readMaterialCandidatesIn(tx: AppTransaction, actor: CustomerActor, ref: VisitMaterialResultReference) {
  return materialCandidatesIn(tx, actor, ref);
}

export function readMaterialCandidates(actor: CustomerActor, ref: VisitMaterialResultReference) {
  // Historical reads retain their compatibility projection. This does not grant write identity.
  return withVisitMaterialTransaction(tx => materialCandidatesIn(tx, actor, ref, true));
}

export function candidateReviewNavigation(actor: CustomerActor, candidateId: number): {
  required: boolean; ref: VisitMaterialResultReference | null;
} {
  return withVisitMaterialTransaction(tx => {
    const currentActor = activeActor(tx, actor);
    const candidate = candidateByIdIn(tx, candidateId);
    if (!candidate) return { required: true, ref: null };
    const bound = hasMaterialResultBindingIn(tx, candidate);
    if (!bound) {
      const history = hasVisitAnalysisHistoryTable() && readVisitAnalysisSnapshotIn(tx, candidate.sourceVisitId, candidate.sourceSummaryId);
      return { required: !!history, ref: null };
    }
    const { visit, assignments } = readVisitMaterialAccess(tx, candidate.sourceVisitId);
    if (!visit || visit.source === "deleted" || visit.customerGroupId !== candidate.customerGroupId
      || !canReadRawDataFor(currentActor, { creatorUserId: visit.creatorUserId, assignedUserIds: assignments.map(row => row.userId) })) {
      return { required: true, ref: null };
    }
    const runs = listVisitMaterialRuns(tx, candidate.sourceVisitId).filter(run => run.status === "done"
      && run.resultId === candidate.sourceSummaryId && run.customerGroupId === candidate.customerGroupId);
    if (runs.length !== 1) return { required: true, ref: null };
    const run = runs[0];
    return { required: true, ref: { customerGroupId: candidate.customerGroupId, visitId: candidate.sourceVisitId,
      batchId: run.batchId, version: run.version, taskId: run.taskId, summaryId: candidate.sourceSummaryId } };
  });
}

function facts(item: AcceptedActionItem | null) {
  return item ? { content: item.content, owner: item.owner, dueDate: item.dueDate } : null;
}

function checkCreate(tx: AppTransaction, candidate: ExtractionCandidate, payload: ActionItemCandidatePayload) {
  const fingerprint = makeActionItemFingerprint({ groupId: candidate.customerGroupId, ...payload });
  const duplicate = groupActionItemsIn(tx, candidate.customerGroupId).some(item => item.fingerprint === fingerprint
    || ((item.sourceType === "accepted_ai_candidate" || item.sourceType === "visit_commitment")
      && item.owner === payload.owner && normalizeActionItemContent(item.content) === normalizeActionItemContent(payload.content)));
  if (duplicate) conflict("正式行动项已存在，请重新比对该候选");
  return fingerprint;
}

function applyAccepted(tx: AppTransaction, actor: CustomerActor, candidate: ExtractionCandidate,
  payload: ActionItemCandidatePayload, operation: "create" | "update" | "attach_evidence",
  target: AcceptedActionItem | null, fields: { content?: string; dueDate?: string | null }, ref: VisitMaterialResultReference | null,
  snapshotCandidateId: string | null = null) {
  const now = new Date();
  let after: AcceptedActionItem;
  if (operation === "create") {
    after = createAcceptedCommitmentIn(tx, actor.id, candidate, payload, checkCreate(tx, candidate, payload), now);
  } else {
    if (!target || target.customerGroupId !== candidate.customerGroupId) {
      throw new TRPCError({ code: "NOT_FOUND", message: "目标行动项不属于该客户" });
    }
    if (operation === "update") {
      after = updateActionItemDetailsIn(tx, actor, { itemId: target.id, expectedVersion: target.version, ...fields }).after;
    } else {
      const attached = attachCommitmentEvidenceIn(tx, candidate, target, payload, now);
      if (!attached) conflict("目标行动项已变化，请重新比对");
      after = attached;
    }
  }
  const decided = decideCommitmentCandidateIn(tx, candidate, { actorId: actor.id, payload,
    actionItemId: after.id, defer: false, now });
  if (!decided) conflict("候选已被其他人处理，请重新读取");
  const eventType = operation === "create" ? "created_from_accepted_candidate"
    : operation === "update" ? "candidate_accepted_update" : "candidate_evidence_attached";
  commitmentEventIn(tx, { actionItemId: after.id, eventType,
    oldValueJson: target ? { evidenceQuote: target.evidenceQuote, before: facts(target) } : null,
    newValueJson: { candidateId: candidate.id, snapshotCandidateId, decision: operation, ref, before: facts(target), after: facts(after) }, createdBy: actor.id });
  writeCommitmentAuditIn(tx, { actorUserId: actor.id, entityType: "extraction_candidate", entityId: candidate.id,
    action: "candidate.accepted", beforeJson: { status: candidate.status, version: candidate.version, value: facts(target) },
    afterJson: { status: "accepted", actionItemId: after.id, operation, snapshotCandidateId,
      edited: JSON.stringify(payload) !== JSON.stringify(candidate.payloadJson), value: facts(after), payload, ref }, source: "ai_accept" });
  return { actionItemId: after.id, version: decided.version };
}

export function reviewCommitments(actor: CustomerActor, input: CommitmentReviewInput): ReviewReceipt {
  return withVisitMaterialTransaction(tx => reviewCommitmentsIn(tx, actor, input));
}

// Internal composition entry: never starts or commits a transaction. The outer
// caller owns rollback and its review/request ledger; throws must propagate.
export function reviewCommitmentsIn(tx: AppTransaction, actor: CustomerActor, raw: CommitmentReviewInput): ReviewReceipt {
  const input = commitmentReviewInput.parse(raw);
  const currentActor = activeActor(tx, actor);
  const current = readMaterialResultIn(tx, currentActor, input);
  requireWrite(tx, currentActor, input.customerGroupId);
  if (!current.result.canReview) throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权核对这次分析" });
  const order = new Map(current.result.candidates.map((candidate, index) => [candidate.id, index]));
  const decisions = [...input.decisions].sort((left, right) => (order.get(left.candidateId) ?? -1) - (order.get(right.candidateId) ?? -1));
  const digest = commitmentReviewDigest(currentActor.id, { ...input, decisions });
  const prior = acceptanceReceiptIn(tx, currentActor.id, input.summaryId, digest);
  if (prior && prior.receipt && typeof prior.receipt === "object") return prior.receipt as ReviewReceipt;
  assertUnmaskedGroupWrite(input.customerGroupId, input.summary, current.result.summary);
  if (current.result.analysisVersion !== input.analysisVersion || current.result.taskVersion !== input.expectedTaskVersion
    || current.result.reviewToken !== input.expectedReviewToken) conflict("分析或核对结果已变化，请重新读取后提交");
  if (!preservesReviewSources(current.originalSummary, input.summary)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "候选结构或来源依据已变化，请恢复原槽位后重新核对" });
  }
  const projection = current.result.candidates.filter(candidate => candidate.category === "commitment").map(candidate => {
    const payload = commitmentPayload(input.summary, candidate.id);
    if (!payload || !matchesOriginalCommitment(current.originalSummary, candidate)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "原候选槽位无法唯一核验" });
    }
    return { candidateId: candidate.id, candidateVersion: input.analysisVersion,
      value: { category: "commitment" as const, content: payload.content, owner: payload.owner, dueDate: payload.dueDate } };
  });
  const snapshot = readConfirmedCommitmentsIn(tx, currentActor, { ...input, currentCandidates: projection });
  if (snapshot.archiveSnapshotVersion !== input.archiveSnapshotVersion) conflict("客户累计档案已变化，请重新比对");
  const bindings = matchingBindings(tx, input, current.result, fixedCandidatesIn(tx, input));
  const seen = new Set<string>();
  const seenRows = new Set<number>();
  const material = readRegisteredVisitMaterial(tx, input);
  const ref: VisitMaterialResultReference = { customerGroupId: input.customerGroupId, visitId: input.visitId,
    batchId: input.batchId, version: input.version, taskId: input.taskId, summaryId: input.summaryId };
  const plans = decisions.map(decision => {
    if (seen.has(decision.candidateId)) throw new TRPCError({ code: "BAD_REQUEST", message: "同一候选包含重复决定" });
    seen.add(decision.candidateId);
    const original = current.result.candidates.find(candidate => candidate.id === decision.candidateId && candidate.category === "commitment");
    const payload = commitmentPayload(input.summary, decision.candidateId);
    if (!original || !payload || decision.candidateVersion !== input.analysisVersion) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "决定不属于这份固定分析" });
    }
    const row = bindings.get(decision.candidateId) ?? null;
    if (!row) {
      if (decision.operation !== "defer") {
        const reason = bindingReason(current.result, decision.candidateId, row);
        const message = reason === "candidate_binding_ambiguous" ? "候选绑定存在歧义，只能暂缓核实"
          : reason === "candidate_binding_invalid" ? "候选绑定已失效，只能暂缓核实"
            : "候选缺少固定身份绑定，只能暂缓核实";
        throw new TRPCError({ code: "PRECONDITION_FAILED", message });
      }
      return { decision, row, payload, target: null };
    }
    if (seenRows.has(row.id)) throw new TRPCError({ code: "BAD_REQUEST", message: "多个决定映射到同一候选" });
    seenRows.add(row.id);
    if (row.status !== "pending" || row.version !== decision.expectedCandidateVersion) conflict("候选决定已变化，请重新读取");
    if (decision.operation === "defer") return { decision, row, payload, target: null };
    const citation = material && original.evidence ? locateVisitAnalysisCitation(material, original.evidence.quote) : null;
    if (!original.evidence || !citation || citation.start !== original.evidence.start || citation.end !== original.evidence.end
      || original.evidence.materialVersion !== input.version
      || original.evidence.quote !== row.evidenceQuote || original.evidence.start !== row.evidenceStart
      || original.evidence.end !== row.evidenceEnd || !validCommitmentDate(payload.dueDate) || !payload.content) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "候选引文或最终承诺值需要重新核实" });
    }
    const related = snapshot.relatedHistory.find(item => item.candidateId === decision.candidateId);
    if (decision.operation === "create") {
      if (row.operation !== "create" || row.targetEntityId !== null) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该候选已绑定原承诺，请重新核对覆盖或补证据操作" });
      }
      checkCreate(tx, row, payload);
      if (related?.itemIds.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该候选关联的旧承诺尚待核实" });
      return { decision, row, payload, target: null };
    }
    const target = actionItemByIdIn(tx, decision.targetId);
    if (!target || target.customerGroupId !== input.customerGroupId) throw new TRPCError({ code: "NOT_FOUND", message: "目标行动项不属于该客户" });
    if (target.version !== decision.targetVersion) conflict("目标行动项版本已变化，请重新比对");
    if (decision.operation === "attach_evidence") {
      if (row.operation !== "attach_evidence" || row.targetEntityId !== target.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "补证据目标与原候选不一致" });
      }
    } else {
      if (!canManageTask(currentActor, target)) throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权修改目标行动项" });
      if (related?.itemIds.length) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该候选关联的旧承诺尚待核实" });
      }
      const confirmed = snapshot.items.find(item => item.id === target.id);
      const originalTarget = commitmentSlot(current.originalSummary, decision.candidateId)?.entry.existingItemId;
      if (confirmed?.confirmation !== "accepted" || !confirmed.canUpdate || target.owner !== payload.owner
        || !matchesCommitmentUpdateTarget(target, payload.content, row.targetEntityId, originalTarget)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该目标尚不适用承诺覆盖" });
      }
      if ((decision.fields.content !== undefined && decision.fields.content !== payload.content)
        || (decision.fields.dueDate !== undefined && decision.fields.dueDate !== payload.dueDate)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "覆盖字段与最终核对值不一致" });
      }
    }
    return { decision, row, payload, target };
  });
  const results: DecisionResult[] = [];
  for (const { decision, row, payload, target } of plans) {
    if (decision.operation === "defer") {
      const decided = row ? decideCommitmentCandidateIn(tx, row, { actorId: currentActor.id, payload,
        actionItemId: null, defer: true, now: new Date() }) : null;
      if (row && !decided) conflict("候选决定已变化，请重新读取");
      writeCommitmentAuditIn(tx, { actorUserId: currentActor.id, entityType: row ? "extraction_candidate" : "visit_summary",
        entityId: row?.id ?? input.summaryId, action: row ? "candidate.deferred" : "commitment.deferred_unmapped",
        beforeJson: row ? { status: row.status, version: row.version } : null,
        afterJson: { candidateId: decision.candidateId, decision: "defer", payload, ref }, source: "human" });
      results.push({ candidateId: decision.candidateId, operation: "defer", extractionCandidateId: row?.id ?? null,
        version: decided?.version ?? null, actionItemId: null });
    } else if (row) {
      const currentTarget = target ? actionItemByIdIn(tx, target.id) ?? null : null;
      const result = applyAccepted(tx, currentActor, row, payload, decision.operation, currentTarget,
        decision.operation === "update" ? decision.fields : {}, ref, decision.candidateId);
      results.push({ candidateId: decision.candidateId, operation: decision.operation, extractionCandidateId: row.id, ...result });
    }
  }
  const confirmState = JSON.stringify(input.summary) === JSON.stringify(current.originalSummary) ? "human_confirmed" : "human_edited";
  if (!updateVisitMaterialReview(tx, { visitId: input.visitId, summaryId: input.summaryId,
    previousRaw: current.review.summaryRaw, previousState: current.review.confirmState, summary: input.summary, confirmState })) {
    conflict("核对结果已变化，请重新读取");
  }
  const updated = readMaterialResultIn(tx, currentActor, input).result;
  const receipt: ReviewReceipt = { success: true, summaryId: input.summaryId, reviewToken: updated.reviewToken, decisions: results };
  writeCommitmentAuditIn(tx, { actorUserId: currentActor.id, entityType: "visit_summary", entityId: input.summaryId,
    action: "commitments.reviewed", beforeJson: { reviewToken: input.expectedReviewToken, archiveSnapshotVersion: input.archiveSnapshotVersion },
    afterJson: { digest, receipt }, source: "human" });
  return receipt;
}

export function acceptCandidate(actor: CustomerActor, input: {
  candidateId: number; expectedVersion: number; editedPayload?: ActionItemCandidatePayload; fixedReview?: CommitmentReviewInput;
}) {
  const fixed = input.fixedReview;
  if (!fixed) return acceptLegacyCommitment(actor, input);
  return withVisitMaterialTransaction(tx => {
    const candidate = candidateByIdIn(tx, input.candidateId);
    if (!candidate || candidate.customerGroupId !== fixed.customerGroupId || candidate.sourceVisitId !== fixed.visitId
      || candidate.sourceSummaryId !== fixed.summaryId || input.editedPayload) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "候选与固定核对请求不一致" });
    }
    const receipt = reviewCommitmentsIn(tx, actor, fixed);
    const decision = receipt.decisions.find(result => result.extractionCandidateId === input.candidateId);
    const submitted = decision && fixed.decisions.find(result => result.candidateId === decision.candidateId);
    if (!decision?.actionItemId || !submitted || submitted.operation === "defer"
      || submitted.expectedCandidateVersion !== input.expectedVersion) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "固定核对请求未采用该候选" });
    }
    return { success: true as const, actionItemId: decision.actionItemId };
  });
}

export function acceptLegacyCommitment(actor: CustomerActor, input: {
  candidateId: number; expectedVersion: number; editedPayload?: ActionItemCandidatePayload;
}) {
  return withVisitMaterialTransaction(tx => {
    const currentActor = activeActor(tx, actor);
    const candidate = candidateByIdIn(tx, input.candidateId);
    if (!candidate) throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
    const { visit, assignments } = readVisitMaterialAccess(tx, candidate.sourceVisitId);
    if (!visit || visit.source === "deleted" || visit.customerGroupId !== candidate.customerGroupId) {
      throw new TRPCError({ code: "NOT_FOUND", message: "候选来源拜访不可用" });
    }
    if (!canReadRawDataFor(currentActor, { creatorUserId: visit.creatorUserId, assignedUserIds: assignments.map(row => row.userId) })
      || !canReviewVisitFor(currentActor, { creatorUserId: visit.creatorUserId,
        projectManagerUserIds: assignments.filter(row => row.role === "project_manager").map(row => row.userId) })) {
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权确认该候选" });
    }
    requireWrite(tx, currentActor, candidate.customerGroupId);
    const bound = hasMaterialResultBindingIn(tx, candidate);
    if (bound || (hasVisitAnalysisHistoryTable() && readVisitAnalysisSnapshotIn(tx, candidate.sourceVisitId, candidate.sourceSummaryId))) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "请打开该固定分析的核对页后采用承诺" });
    }
    if (candidate.candidateType !== "action_item" || (candidate.operation !== "create" && candidate.operation !== "attach_evidence")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "暂不支持该候选操作" });
    }
    if (candidate.status !== "pending" || candidate.version !== input.expectedVersion) conflict("候选已被其他人处理，请重新读取");
    if (input.editedPayload) assertUnmaskedGroupWrite(candidate.customerGroupId, input.editedPayload, candidate.payloadJson);
    const payload = ActionItemCandidatePayloadSchema.parse(input.editedPayload ?? candidate.payloadJson);
    const target = candidate.targetEntityId == null ? null : actionItemByIdIn(tx, candidate.targetEntityId) ?? null;
    const result = applyAccepted(tx, currentActor, candidate, payload, candidate.operation, target, {}, null);
    return { success: true as const, actionItemId: result.actionItemId };
  });
}
