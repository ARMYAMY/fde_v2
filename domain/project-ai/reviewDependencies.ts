import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";

export type ReviewDependencyItem = {
  payload: ProjectAiCandidate;
  phaseId?: number;
};

type RequireKey = (key: string, type?: ProjectAiCandidate["type"]) => void;
const missingPhase = "任务必须关联当前项目的有效阶段，或同时勾选阶段建议";

export function indexReviewKeys(
  items: readonly ReviewDependencyItem[]
): RequireKey {
  const byKey = new Map<string, ProjectAiCandidate>();
  for (const { payload } of items) {
    if (!payload.candidateKey) continue;
    if (byKey.has(payload.candidateKey))
      throw new Error("建议的依赖标识重复，请重新分析");
    byKey.set(payload.candidateKey, payload);
  }
  return (key, type) => {
    const dependency = byKey.get(key);
    if (!dependency || (type && dependency.type !== type))
      throw new Error(
        `缺少所需的依赖建议：${key}，请一并勾选或改为关联现有内容`
      );
  };
}

// A phase selected by candidate key only needs the key's type checked here.
// An existing phase (including a task's current parent) must be read in the project.
export function checkReviewKeysAndResolvePhase(
  { payload, phaseId }: ReviewDependencyItem,
  requireKey: RequireKey
): { phaseId: number } | { taskId: number } | undefined {
  for (const key of payload.dependsOnKeys ?? []) requireKey(key);
  if (payload.type !== "action_item") return;
  const selectedPhaseId = phaseId ?? payload.phaseId;
  if (selectedPhaseId) return { phaseId: selectedPhaseId };
  if (payload.phaseCandidateKey) {
    requireKey(payload.phaseCandidateKey, "plan_phase");
    return;
  }
  if (payload.targetEntityId && payload.operation !== "create")
    return { taskId: payload.targetEntityId };
  throw new Error(missingPhase);
}

export function assertReviewPhaseExists(exists: boolean) {
  if (!exists) throw new Error(missingPhase);
}

export function checkReviewRequirementKeys(
  payload: ProjectAiCandidate,
  requireKey: RequireKey
) {
  if (payload.type !== "action_item" && payload.type !== "delivery_draft")
    return [];
  for (const key of payload.requirementCandidateKeys ?? [])
    requireKey(key, "requirement");
  return [...new Set(payload.requirementIds ?? [])];
}

export function assertReviewRequirementsFound(expected: number, found: number) {
  if (found !== expected) throw new Error("部分关联需求不存在或不属于当前项目");
}

export function assertReviewDeliveryAllowed(
  payload: Extract<ProjectAiCandidate, { type: "delivery_draft" }>,
  deliveryEnabled: boolean
) {
  if (!deliveryEnabled) throw new Error("项目交付版本功能当前未启用");
  if ((payload.operation ?? "create") !== "create")
    throw new Error("AI交付草稿暂不直接覆盖已有版本，请改为新建或手工合并");
}
