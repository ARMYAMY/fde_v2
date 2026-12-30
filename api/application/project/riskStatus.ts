import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import type { RiskStatusInput } from "../../../contracts/riskStatus";
import { riskClosureError } from "../../../domain/project/riskStatus";
import { riskEditingTransaction, type RiskEditingStore } from "../../../db/repositories/project-risk/riskEditingRepository";
import { listProjectRisks } from "../../../db/repositories/project-risk/riskQueries";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { resolveRiskOperation } from "./riskOperations";

export function readProjectRisks(actor: ProjectActor, projectId: number) {
  return riskEditingTransaction(store => {
    requireRiskProject(store.access, actor, projectId, "read");
    return listProjectRisks(projectId);
  });
}

export function changeRiskStatus(actor: ProjectActor, input: RiskStatusInput) {
  return riskEditingTransaction(store => ({ ok: true, risk: changeRiskStatusIn(store, actor, input).risk }));
}

export function changeRiskStatusIn(store: RiskEditingStore, actor: ProjectActor, input: RiskStatusInput) {
  const access = requireRiskAccess(store.access, actor, input.riskId, "manage");
  const op = resolveRiskOperation(store, access.project.id, actor.id, "status", input);
  if (op.replay) return { risk: op.replay, replayed: true };
  // Preserve the legacy null/omitted-note behavior: retain the stored measure.
  const mitigation = input.note ?? access.risk.mitigation;
  const error = riskClosureError(input.status, mitigation);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
  const risk = store.update(input.riskId, input.expectedVersion, { status: input.status, mitigation });
  if (!risk) throw new TRPCError({ code: "CONFLICT", message: "风险状态已变化，请核对最新记录；草稿已保留" });
  store.recordChange({
    project: access.project, actorId: actor.id, entityType: "risk", entityId: risk.id,
    action: "risk.status_changed", eventType: "project_state",
    title: `风险状态变化：${risk.code} → ${input.status}`, summary: input.note,
    uniqueKey: op.uniqueKey, metadata: op.metadata,
    beforeJson: { status: access.risk.status, mitigation: access.risk.mitigation },
    afterJson: { status: risk.status, mitigation: risk.mitigation },
  });
  return { risk, replayed: false };
}
