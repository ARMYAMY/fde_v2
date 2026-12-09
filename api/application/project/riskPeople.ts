import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { evaluateRiskPeople } from "../../../domain/project/riskPeople";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { readRiskPeople, writeRiskPeople } from "../../../db/repositories/project-risk/riskPeople";

export function readProjectRiskPeople(actor: ProjectActor, projectId: number) {
  return readRiskPeople(operations => {
    requireRiskProject(operations.access, actor, projectId, "read");
    const collaborators = operations.collaborators(projectId);
    return { eligible: operations.eligible(projectId), risks: operations.listRisks(projectId).map(risk => ({ ...risk,
      collaborators: collaborators.filter(person => person.riskId === risk.riskId) })) };
  });
}

export function assignRiskPeople(actor: ProjectActor, input: {
  riskId: number; expectedVersion: number; ownerUserId: number | null; collaboratorIds: number[];
}) {
  return writeRiskPeople(operations => {
    const { project, risk } = requireRiskAccess(operations.access, actor, input.riskId, "manage");
    if (risk.version !== input.expectedVersion)
      throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新，请核对最新人员后重试" });
    const previous = { ownerUserId: risk.ownerUserId,
      collaboratorIds: operations.collaborators(risk.projectId).filter(p => p.riskId === risk.id).map(p => p.userId) };
    const result = evaluateRiskPeople(input, operations.eligible(risk.projectId).map(person => person.userId), previous);
    if (!result.ok) throw new TRPCError({ code: "BAD_REQUEST", message: result.message });
    const next = result.people;
    if (!operations.updateOwner(risk.id, input.expectedVersion, next.ownerUserId))
      throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新" });
    operations.replaceCollaborators(risk.projectId, risk.id, next.collaboratorIds, actor.id);
    operations.recordChange(project, risk, actor.id, previous, next);
    return { ...next, riskId: risk.id, version: risk.version + 1 };
  });
}
