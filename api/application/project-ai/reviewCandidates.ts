import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";
import type {
  ReviewTx,
  RunReviewTransaction,
} from "../../../db/repositories/project-ai/reviewRepository";
import { writeReviewedEntity } from "./acceptCandidate";

type ProjectRevision = { id: number; version: number; memoryRevision: number };
type CandidateVersion = { id: number; version: number };
type Target = { entityId: number; entityType: string };
type ReviewOptions = {
  targetMode?: "draft" | "confirm";
  phaseId?: number;
  ownerUserId?: number | null;
};
type ReviewItem = { candidate: CandidateVersion; payload: ProjectAiCandidate };
type SingleInput = ReviewItem &
  ReviewOptions & {
    project: ProjectRevision;
    actorId: number;
    deliveryRequirementIds?: number[];
    taskRequirementIds?: number[];
    batchKey?: string | null;
  };

function acceptInReview(
  tx: ReviewTx,
  input: SingleInput,
  deliveryEnabled: boolean
) {
  const { entityType, entityId, title, projectPatch } = writeReviewedEntity(
    tx,
    input,
    deliveryEnabled
  );
  if (input.payload.type === "action_item") {
    if (!input.taskRequirementIds && input.payload.requirementCandidateKeys?.length)
      throw new Error("请同时采纳所属需求建议，或选择同项目的一条现有需求");
    tx.assignTaskRequirement(entityId, input.taskRequirementIds ?? input.payload.requirementIds ?? [], input.actorId);
  }
  // The shipped evidence table accepts only these two entity types. All nine
  // preserve the reviewed evidence and accepted object on the candidate row.
  if (entityType === "requirement" || entityType === "decision") {
    tx.addEvidence(
      entityType,
      entityId,
      input.payload.sourceDocumentId,
      input.actorId
    );
  }
  const nextRevision = tx.recordAcceptance({
    expectedVersion: input.project.version,
    memoryRevision: input.project.memoryRevision,
    actorId: input.actorId,
    candidateId: input.candidate.id,
    payload: input.payload,
    entityType,
    entityId,
    title,
    projectPatch,
    batchKey: input.batchKey,
  });
  tx.markAccepted({
    candidate: input.candidate,
    payload: input.payload,
    targetMode: input.targetMode,
    actorId: input.actorId,
    entityType,
    entityId,
  });
  return { entityType, entityId, nextRevision };
}

function revisionAt(project: ProjectRevision, index: number): ProjectRevision {
  return {
    id: project.id,
    version: project.version + index,
    memoryRevision: project.memoryRevision + index,
  };
}

export function acceptCandidate(
  input: SingleInput,
  transact: RunReviewTransaction,
  deliveryEnabled: boolean
) {
  return transact(tx => {
    const result = acceptInReview(tx, input, deliveryEnabled);
    tx.enqueueSummary(result.nextRevision, input.actorId);
    return result;
  });
}

export function acceptCandidatesBatch(
  input: ReviewOptions & {
    project: ProjectRevision;
    actorId: number;
    items: ReviewItem[];
    batchKey?: string | null;
  },
  transact: RunReviewTransaction,
  deliveryEnabled: boolean
) {
  if (!input.items.length) throw new Error("请至少选择一条AI建议");
  return transact(tx => {
    const results = input.items.map((item, index) =>
      acceptInReview(
        tx,
        {
          candidate: item.candidate,
          payload: item.payload,
          project: revisionAt(input.project, index),
          actorId: input.actorId,
          targetMode: input.targetMode,
          phaseId: input.phaseId,
          ownerUserId: input.ownerUserId,
          batchKey: input.batchKey,
        },
        deliveryEnabled
      )
    );
    const nextRevision = results.at(-1)!.nextRevision;
    tx.enqueueSummary(nextRevision, input.actorId);
    return { results, nextRevision };
  });
}

const reviewOrder: Record<ProjectAiCandidate["type"], number> = {
  project_profile: 0,
  requirement: 1,
  decision: 2,
  plan_phase: 3,
  action_item: 4,
  progress_update: 5,
  risk: 6,
  stakeholder: 7,
  delivery_draft: 8,
};

function resolveRequirementIds(
  payload: Extract<
    ProjectAiCandidate,
    { type: "action_item" | "delivery_draft" }
  >,
  acceptedByKey: Map<string, Target>
) {
  const ids = new Set(payload.requirementIds ?? []);
  for (const key of payload.requirementCandidateKeys ?? []) {
    const target = acceptedByKey.get(key);
    if (target?.entityType === "requirement") ids.add(target.entityId);
  }
  return [...ids];
}

export function commitReviewBatch(
  input: {
    project: ProjectRevision;
    actorId: number;
    aiRunId: number;
    items: Array<
      ReviewOptions & {
        candidate: CandidateVersion & { aiRunId: number };
        payload: ProjectAiCandidate;
      }
    >;
  },
  transact: RunReviewTransaction,
  deliveryEnabled: boolean
) {
  if (!input.items.length) throw new Error("请至少选择一条AI建议");
  if (input.items.some(item => item.candidate.aiRunId !== input.aiRunId))
    throw new Error("只能提交同一次AI分析产生的建议");
  if (
    input.items.some(({ payload }) =>
      ["conflict", "possible_duplicate"].includes(payload.operation ?? "create")
    )
  )
    throw new Error("冲突或可能重复的建议必须逐条处理");

  const ordered = [...input.items].sort(
    (a, b) => reviewOrder[a.payload.type] - reviewOrder[b.payload.type]
  );
  const batchKey = `${input.project.id}:${input.actorId}:ai-run-${input.aiRunId}`;
  return transact(tx => {
    // Validation follows the original request order, even though dependent
    // objects are written in type order.
    tx.validateDependencies(input.items, deliveryEnabled);
    const acceptedByKey = new Map<string, Target>();
    const results = ordered.map((item, index) => {
      const { payload } = item;
      let phaseId = item.phaseId;
      if (payload.type === "action_item") {
        phaseId =
          phaseId ??
          payload.phaseId ??
          (payload.phaseCandidateKey
            ? acceptedByKey.get(payload.phaseCandidateKey)?.entityId
            : undefined);
      }
      const accepted = acceptInReview(
        tx,
        {
          candidate: item.candidate,
          payload,
          project: revisionAt(input.project, index),
          actorId: input.actorId,
          targetMode: item.targetMode,
          ownerUserId: item.ownerUserId,
          phaseId,
          taskRequirementIds: payload.type === "action_item" ? resolveRequirementIds(payload, acceptedByKey) : undefined,
          deliveryRequirementIds:
            payload.type === "delivery_draft"
              ? resolveRequirementIds(payload, acceptedByKey)
              : undefined,
          batchKey,
        },
        deliveryEnabled
      );
      if (payload.candidateKey)
        acceptedByKey.set(payload.candidateKey, accepted);
      return {
        candidateId: item.candidate.id,
        candidateType: payload.type,
        entityType: accepted.entityType,
        entityId: accepted.entityId,
      };
    });
    const nextRevision = input.project.memoryRevision + results.length;
    tx.enqueueSummary(nextRevision, input.actorId);
    return { results, nextRevision };
  });
}
