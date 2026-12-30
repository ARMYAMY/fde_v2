import { TRPCError } from "@trpc/server";
import type {
  RiskCreateInput,
  RiskUpdateInput,
} from "../../../contracts/riskEditing";
import type { ProjectActor } from "../../../domain/project/access";
import { canManageProject } from "../../../domain/project/access";
import { defaultRiskOwner, nextRiskCode } from "../../../domain/project/riskEditing";
import { riskClosureError } from "../../../domain/project/riskStatus";
import { riskOperationKey } from "../../core/project/riskOperationKey";
import { riskEditingTransaction } from "../../../db/repositories/project-risk/riskEditingRepository";
import type { RiskEditingStore } from "../../../db/repositories/project-risk/riskEditingRepository";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";

// Historical project members intentionally include disabled accounts. Only this
// creation default filters eligibility; do not hide historical assignments.
export function getRiskCreateDefaults(actor: ProjectActor, projectId: number) {
  return riskEditingTransaction(store => {
    const { project } = requireRiskProject(store.access, actor, projectId);
    const eligible = [...new Set([actor.id, project.ownerUserId])]
      .filter(id => store.access.getAccount(id)?.status === "approved" &&
        store.access.getMembership(projectId, id))
      .map(userId => ({ userId }));
    return {
      ownerUserId: defaultRiskOwner(actor.id, project.ownerUserId, eligible),
      expectedProjectVersion: project.version,
    };
  });
}

export function resolveRiskOperation(
  store: Pick<RiskEditingStore, "findReceipt" | "access">,
  projectId: number,
  actorId: number,
  action: string,
  input: { operationId?: string }
) {
  const { uniqueKey, fingerprint, metadata } = riskOperationKey(
    projectId,
    actorId,
    action,
    input
  );
  const prior = store.findReceipt(uniqueKey);
  if (prior && prior.metadataJson?.riskOperationHash !== fingerprint)
    throw new TRPCError({
      code: "CONFLICT",
      message: "原提交内容已变化，请重新核对",
    });
  const candidate = prior
    ? store.access.getRisk(Number(prior.targetId))
    : undefined;
  const replay = candidate?.projectId === projectId ? candidate : undefined;
  if (prior && (!replay || (replay.deletedAt && action !== "delete")))
    throw new TRPCError({
      code: "CONFLICT",
      message: "原操作已完成，风险已移除；不会重复创建",
    });
  return { uniqueKey, replay, metadata };
}

export function createRisk(actor: ProjectActor, input: RiskCreateInput) {
  return riskEditingTransaction(store => createRiskIn(store, actor, input).risk);
}

export function createRiskIn(store: RiskEditingStore, actor: ProjectActor, input: RiskCreateInput) {
  const access = requireRiskProject(store.access, actor, input.projectId);
  const op = resolveRiskOperation(store, input.projectId, actor.id, "create", input);
  if (op.replay) return { risk: op.replay, replayed: true };
  if (access.project.version !== input.expectedProjectVersion)
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目已更新，请重新核对后新增",
    });
  if (
    input.ownerUserId &&
    input.ownerUserId !== actor.id &&
    !canManageProject(access.actor, access.project)
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目管理者可以分配其他负责人",
    });
  store.validateOwner(input.projectId, input.ownerUserId ?? null);
  const row = store.insert({
    projectId: input.projectId,
    code: nextRiskCode(store.listCodes(input.projectId)),
    description: input.description,
    impact: input.impact ?? null,
    likelihood: input.likelihood ?? "medium",
    mitigation: input.mitigation ?? null,
    ownerUserId: input.ownerUserId ?? null,
    createdBy: actor.id,
  });
  store.recordChange({
    project: access.project,
    actorId: actor.id,
    entityType: "risk",
    entityId: row.id,
    action: "risk.created",
    eventType: "project_state",
    title: `新增风险：${row.code}`,
    summary: row.description,
    uniqueKey: op.uniqueKey,
    metadata: op.metadata,
    afterJson: {
      code: row.code,
      description: row.description,
      status: row.status,
    },
  });
  return { risk: row, replayed: false };
}

export function updateRisk(actor: ProjectActor, input: RiskUpdateInput) {
  return riskEditingTransaction(store => ({ ok: true, risk: updateRiskIn(store, actor, input).risk }));
}

export function updateRiskIn(store: RiskEditingStore, actor: ProjectActor, input: RiskUpdateInput) {
  const access = requireRiskAccess(store.access, actor, input.riskId);
  const op = resolveRiskOperation(store, access.project.id, actor.id, "update", input);
  if (op.replay) return { risk: op.replay, replayed: true };
  const {
    operationId: _operationId,
    expectedVersion,
    riskId,
    ...patch
  } = input;
  if (patch.mitigation !== undefined) {
    const error = riskClosureError(access.risk.status, patch.mitigation);
    if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
  }
  if (
    patch.ownerUserId !== undefined &&
    !canManageProject(access.actor, access.project)
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目管理者可以调整负责人",
    });
  const people = patch.ownerUserId === undefined ? undefined : store.changeOwner(
    access.project.id, riskId, patch.ownerUserId, actor.id
  );
  const row = store.update(riskId, expectedVersion, patch);
  if (!row)
    throw new TRPCError({
      code: "CONFLICT",
      message: "风险已被其他人更新，请重新核对；草稿已保留",
    });
  store.recordChange({
    project: access.project,
    actorId: actor.id,
    entityType: "risk",
    entityId: riskId,
    action: "risk.updated",
    eventType: "project_state",
    title: `更新风险：${row.code}`,
    uniqueKey: op.uniqueKey,
    metadata: op.metadata,
    beforeJson: { ...access.risk, ...(people ? { collaboratorIds: people.before.collaboratorIds } : {}) },
    afterJson: { ...patch, ...(people ? { collaboratorIds: people.after.collaboratorIds } : {}) },
  });
  return { risk: row, replayed: false };
}
