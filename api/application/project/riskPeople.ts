import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { projectRisks, users } from "@db/schema";
import type { AppTransaction } from "../../queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { database, writeMemoryChange } from "../../services/projectMemoryAccess";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";
import { readRiskCollaborators, eligibleRiskPeople, validateRiskPeople, replaceRiskCollaborators }
  from "../../../db/repositories/project-risk/riskPeople";

export function readProjectRiskPeople(actor: ProjectActor, projectId: number) {
  return database().transaction(tx => {
    requireRiskProject(tx, actor, projectId, "read");
    const collaborators = readRiskCollaborators(tx, projectId);
    const risks = tx.select({ riskId: projectRisks.id, version: projectRisks.version,
      ownerUserId: projectRisks.ownerUserId, username: users.username, displayName: users.displayName })
      .from(projectRisks).leftJoin(users, eq(users.id, projectRisks.ownerUserId))
      .where(eq(projectRisks.projectId, projectId)).all();
    return { eligible: eligibleRiskPeople(tx, projectId), risks: risks.map(risk => ({ ...risk,
      collaborators: collaborators.filter(person => person.riskId === risk.riskId) })) };
  });
}

export function prepareRiskPeople(tx: AppTransaction, projectId: number,
  ownerUserId: number | null, collaboratorIds: number[]) {
  return validateRiskPeople(tx, projectId, ownerUserId, collaboratorIds);
}

// Compatibility for the existing owner-only update. Caller must authorize manage and perform
// its risk version update + audit in the same transaction. Returning snapshots allows that audit.
export function prepareRiskOwnerChange(tx: AppTransaction, projectId: number, riskId: number,
  ownerUserId: number | null, actorId: number) {
  const risk = tx.select().from(projectRisks)
    .where(and(eq(projectRisks.projectId, projectId), eq(projectRisks.id, riskId))).get();
  if (!risk) throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在" });
  const previous = { ownerUserId: risk.ownerUserId,
    collaboratorIds: readRiskCollaborators(tx, projectId).filter(p => p.riskId === riskId).map(p => p.userId) };
  const next = validateRiskPeople(tx, projectId, ownerUserId,
    previous.collaboratorIds.filter(id => id !== ownerUserId), previous);
  replaceRiskCollaborators(tx, projectId, riskId, next.collaboratorIds, actorId);
  return { before: previous, after: next };
}

export function assignRiskPeople(actor: ProjectActor, input: {
  riskId: number; expectedVersion: number; ownerUserId: number | null; collaboratorIds: number[];
}) {
  return database().transaction(tx => {
    const { project, risk } = requireRiskAccess(tx, actor, input.riskId, "manage");
    if (risk.version !== input.expectedVersion)
      throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新，请核对最新人员后重试" });
    const previous = { ownerUserId: risk.ownerUserId,
      collaboratorIds: readRiskCollaborators(tx, risk.projectId).filter(p => p.riskId === risk.id).map(p => p.userId) };
    const next = validateRiskPeople(tx, risk.projectId, input.ownerUserId, input.collaboratorIds, previous);
    const result = tx.update(projectRisks).set({ ownerUserId: next.ownerUserId,
      version: sql`${projectRisks.version} + 1`, updatedAt: new Date() })
      .where(and(eq(projectRisks.id, risk.id), eq(projectRisks.version, input.expectedVersion))).run();
    if (result.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "风险已被其他人更新" });
    replaceRiskCollaborators(tx, risk.projectId, risk.id, next.collaboratorIds, actor.id);
    writeMemoryChange(tx, { project, actorId: actor.id, entityType: "risk", entityId: risk.id,
      action: "risk.people_changed", eventType: "project_state", importance: "detail",
      title: `更新风险人员：${risk.code}`, uniqueKey: `project-risk:${risk.id}:people:v${risk.version + 1}`,
      beforeJson: previous, afterJson: next });
    return { ...next, riskId: risk.id, version: risk.version + 1 };
  }, { behavior: "immediate" });
}
