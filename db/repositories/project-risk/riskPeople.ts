import { TRPCError } from "@trpc/server";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import { projectMembers, projectRisks, projectRiskCollaborators, users } from "../../schema";
import type { AppDatabase, AppTransaction } from "../../../api/queries/connection";

export function readRiskCollaborators(db: AppDatabase | AppTransaction, projectId: number) {
  // Scope through the parent too: future soft deletion must filter that parent here.
  return db.select({ riskId: projectRisks.id, userId: users.id,
    username: users.username, displayName: users.displayName })
    .from(projectRiskCollaborators)
    .innerJoin(projectRisks, and(eq(projectRisks.id, projectRiskCollaborators.riskId),
      eq(projectRisks.projectId, projectRiskCollaborators.projectId)))
    .innerJoin(users, eq(users.id, projectRiskCollaborators.userId))
    .where(eq(projectRisks.projectId, projectId))
    .orderBy(projectRisks.id, users.id).all();
}

export function eligibleRiskPeople(db: AppDatabase | AppTransaction, projectId: number) {
  return db.select({ userId: users.id, username: users.username, displayName: users.displayName })
    .from(projectMembers).innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt),
      eq(users.status, "approved"))).all();
}

export function validateRiskPeople(tx: AppTransaction, projectId: number,
  ownerUserId: number | null, requested: number[],
  previous?: { ownerUserId: number | null; collaboratorIds: number[] }) {
  const collaboratorIds = [...new Set(requested)].sort((a, b) => a - b);
  if (ownerUserId !== null && collaboratorIds.includes(ownerUserId))
    throw new TRPCError({ code: "BAD_REQUEST", message: "主负责人不能同时是协作人" });
  const eligible = new Set(eligibleRiskPeople(tx, projectId).map(person => person.userId));
  // Existing historical references may remain in their role or be removed; never promote/re-add
  // an ineligible person. Membership changes do not erase the historical assignment/audit.
  if ((ownerUserId !== null && ownerUserId !== previous?.ownerUserId && !eligible.has(ownerUserId)) ||
      collaboratorIds.some(id => !previous?.collaboratorIds.includes(id) && !eligible.has(id)))
    throw new TRPCError({ code: "BAD_REQUEST", message: "人员分工未保存，请选择当前项目的有效成员" });
  return { ownerUserId, collaboratorIds };
}

export function replaceRiskCollaborators(tx: AppTransaction, projectId: number,
  riskId: number, userIds: number[], actorId: number) {
  const scope = and(eq(projectRiskCollaborators.projectId, projectId), eq(projectRiskCollaborators.riskId, riskId));
  // Preserve provenance for retained assignments rather than delete/recreate every row.
  tx.delete(projectRiskCollaborators).where(userIds.length
    ? and(scope, notInArray(projectRiskCollaborators.userId, userIds)) : scope).run();
  if (userIds.length) tx.insert(projectRiskCollaborators).values(userIds.map(userId => ({
    projectId, riskId, userId, createdBy: actorId,
  }))).onConflictDoNothing().run();
}
