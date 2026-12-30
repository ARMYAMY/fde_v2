import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { evaluateRiskPeople } from "../../../domain/project/riskPeople";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { resolveRiskOperation } from "./riskOperations";
import { riskEditingTransaction, type RiskEditingStore } from "../../../db/repositories/project-risk/riskEditingRepository";
import { readRiskPeople } from "../../../db/repositories/project-risk/riskPeople";

export function readProjectRiskPeople(actor: ProjectActor, projectId: number) {
  return readRiskPeople(operations => {
    requireRiskProject(operations.access, actor, projectId, "read");
    const collaborators = operations.collaborators(projectId);
    return { eligible: operations.eligible(projectId), risks: operations.listRisks(projectId).map(risk => ({ ...risk,
      collaborators: collaborators.filter(person => person.riskId === risk.riskId) })) };
  });
}

type Assignment = {
  riskId: number;
  expectedVersion: number;
  ownerUserId: number | null;
  collaboratorIds: number[];
};

export function assignRiskPeople(actor: ProjectActor, input: Assignment) {
  return riskEditingTransaction(store => {
    const { risk, collaboratorIds } = assignRiskPeopleIn(store, actor, input);
    return { ownerUserId: risk.ownerUserId, collaboratorIds, riskId: risk.id, version: risk.version };
  });
}

export function assignRiskPeopleIn(
  store: RiskEditingStore,
  actor: ProjectActor,
  input: Assignment & { operationId?: string }
) {
  const { project, risk } = requireRiskAccess(store.access, actor, input.riskId, "manage");
  // The web form uses versioned events. MCP also needs a durable identity across lost responses.
  const op = input.operationId
    ? resolveRiskOperation(store, project.id, actor.id, "people", input)
    : undefined;
  const previous = {
    ownerUserId: risk.ownerUserId,
    collaboratorIds: store.people.collaboratorIds(project.id, risk.id),
  };
  if (op?.replay) return { risk: op.replay, collaboratorIds: previous.collaboratorIds, replayed: true };
  if (risk.version !== input.expectedVersion)
    throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新，请核对最新人员后重试" });
  const result = evaluateRiskPeople(input, store.people.eligible(project.id).map(person => person.userId), previous);
  if (!result.ok) throw new TRPCError({ code: "BAD_REQUEST", message: result.message });
  const next = result.people;
  const saved = store.update(risk.id, input.expectedVersion, { ownerUserId: next.ownerUserId });
  if (!saved) throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新" });
  store.people.replaceCollaborators(project.id, risk.id, next.collaboratorIds, actor.id);
  const collaboratorIds = store.people.collaboratorIds(project.id, risk.id);
  if (collaboratorIds.length !== next.collaboratorIds.length ||
      collaboratorIds.some((id, index) => id !== next.collaboratorIds[index]))
    throw new TRPCError({ code: "CONFLICT", message: "协作人员与提交名单不一致，请重新核对" });
  store.recordChange({
    project, actorId: actor.id, entityType: "risk", entityId: risk.id,
    action: "risk.people_changed", eventType: "project_state", importance: "detail",
    title: `更新风险人员：${risk.code}`,
    uniqueKey: op?.uniqueKey ?? `project-risk:${risk.id}:people:v${saved.version}`,
    metadata: op?.metadata, beforeJson: previous, afterJson: next,
  });
  return { risk: saved, collaboratorIds, replayed: false };
}
