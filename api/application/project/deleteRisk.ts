import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import type { RiskDeletionInput, RiskDeletionTarget } from "../../../contracts/riskDeletion";
import { riskDeletionTransaction, readDeletedRiskIds } from "../../../db/repositories/project-risk/riskDeletion";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { resolveRiskOperation } from "./riskOperations";
import { cleanupDeletedRiskImages } from "./riskImages";

export function previewRiskDeletion(actor: ProjectActor, input: RiskDeletionTarget) {
  return riskDeletionTransaction(store => {
    const { risk } = requireRiskAccess(store.access, actor, input.riskId, "manage");
    if (risk.projectId !== input.projectId) missing();
    return { code: risk.code, description: risk.description, expectedVersion: risk.version,
      peopleCount: store.collaborators(risk.id).length + Number(risk.ownerUserId !== null),
      imageCount: store.images(risk.id).filter(row => row.state === "active" || row.state === "uploading").length };
  });
}
function missing(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在或已删除" });
}
export async function deleteRisk(actor: ProjectActor, input: RiskDeletionInput) {
  const receipt = riskDeletionTransaction(store => {
    // Re-authorize before an exact replay, even when the original object is retired.
    const { project } = requireRiskProject(store.access, actor, input.projectId, "manage");
    const risk = store.access.getRisk(input.riskId);
    if (!risk || risk.projectId !== input.projectId) missing();
    const op = resolveRiskOperation(store, input.projectId, actor.id, "delete", input);
    if (op.replay) {
      if (op.replay.id !== risk.id || !risk.deletedAt)
        throw new TRPCError({ code: "CONFLICT", message: "原删除结果不匹配，请重新核对" });
      return { riskId: risk.id, status: "alreadyDeleted" as const };
    }
    if (risk.deletedAt) missing();
    if (risk.version !== input.expectedVersion)
      throw new TRPCError({ code: "CONFLICT", message: "风险内容、人员或图片已变化，请重新核对后删除" });
    const people = store.collaborators(risk.id).map(row => row.userId);
    const row = store.markDeleted(risk.id, input.expectedVersion, actor.id);
    if (!row) throw new TRPCError({ code: "CONFLICT", message: "风险已变化，请重新核对后删除" });
    store.retireImages(risk.id);
    store.recordChange({ project, actorId: actor.id, entityType: "risk", entityId: risk.id,
      action: "risk.deleted", eventType: "project_state", importance: "key",
      title: `删除风险：${risk.code}`, summary: "仅移除本风险及当前分工，历史继续保留；图片停用后单独清理",
      uniqueKey: op.uniqueKey, metadata: op.metadata,
      beforeJson: { ...risk, collaboratorIds: people },
      afterJson: { deletedAt: row.deletedAt?.toISOString(), deletedBy: actor.id, version: row.version } });
    return { riskId: risk.id, status: "deleted" as const };
  });
  // The committed deletion is independent from physical file cleanup.
  const cleanup = await cleanupDeletedRiskImages(actor, input)
    .catch(() => ({ cleanupPending: true, pendingImages: null }));
  return { ...receipt, ...cleanup };
}
export const deletedHistoryRiskIds = readDeletedRiskIds;

export function markDeletedRiskHistory<T extends { targetType: string | null; targetId: number | null; title: string }>(projectId: number, rows: T[]): T[] {
  const deleted = readDeletedRiskIds(projectId, rows.filter(row => row.targetType === "risk")
    .flatMap(row => row.targetId === null ? [] : [row.targetId]));
  return rows.map(row => row.targetType === "risk" && deleted.has(row.targetId ?? -1)
    ? { ...row, title: `${row.title}（关联风险已删除）` } : row);
}
