import { TRPCError } from "@trpc/server";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import { projectMembers, projectRisks, projectRiskCollaborators, users } from "../../schema";
import type { AppDatabase, AppTransaction } from "../../../api/queries/connection";
import { database } from "../../../api/services/projectMemoryAccess";
import { evaluateRiskPeople } from "../../../domain/project/riskPeople";
import type { RiskPeople } from "../../../domain/project/riskPeople";
import { createRiskAccessReader } from "./riskAccessRepository";

export function readRiskCollaborators(db: AppDatabase | AppTransaction, projectId: number, riskId?: number) {
  // Preserve assignment provenance; only the parent decides whether it is current work.
  return db.select({ riskId: projectRisks.id, userId: users.id,
    username: users.username, displayName: users.displayName })
    .from(projectRiskCollaborators)
    .innerJoin(projectRisks, and(eq(projectRisks.id, projectRiskCollaborators.riskId),
      eq(projectRisks.projectId, projectRiskCollaborators.projectId)))
    .innerJoin(users, eq(users.id, projectRiskCollaborators.userId))
    .where(and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt),
      riskId === undefined ? undefined : eq(projectRisks.id, riskId)))
    .orderBy(projectRisks.id, users.id).all();
}

export function eligibleRiskPeople(db: AppDatabase | AppTransaction, projectId: number) {
  return db.select({ userId: users.id, username: users.username, displayName: users.displayName })
    .from(projectMembers).innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt),
      eq(users.status, "approved"))).all();
}

// Compatibility adapter for create/update/AI transactions, without a nested transaction.
export function validateRiskPeople(tx: AppTransaction, projectId: number,
  ownerUserId: number | null, requested: number[], previous?: RiskPeople) {
  const result = evaluateRiskPeople({ ownerUserId, collaboratorIds: requested },
    eligibleRiskPeople(tx, projectId).map(person => person.userId), previous);
  if (!result.ok) throw new TRPCError({ code: "BAD_REQUEST", message: result.message });
  return result.people;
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

export const prepareRiskPeople = validateRiskPeople;

// Caller authorizes manage and updates risk version/audit within this same transaction.
export function prepareRiskOwnerChange(tx: AppTransaction, projectId: number, riskId: number,
  ownerUserId: number | null, actorId: number) {
  const risk = tx.select().from(projectRisks)
    .where(and(eq(projectRisks.projectId, projectId), eq(projectRisks.id, riskId), isNull(projectRisks.deletedAt))).get();
  if (!risk) throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在" });
  const previous = { ownerUserId: risk.ownerUserId,
    collaboratorIds: readRiskCollaborators(tx, projectId).filter(p => p.riskId === riskId).map(p => p.userId) };
  const next = validateRiskPeople(tx, projectId, ownerUserId,
    previous.collaboratorIds.filter(id => id !== ownerUserId), previous);
  replaceRiskCollaborators(tx, projectId, riskId, next.collaboratorIds, actorId);
  return { before: previous, after: next };
}

export function createRiskPeopleOperations(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    eligible: (projectId: number) => eligibleRiskPeople(tx, projectId),
    collaborators: (projectId: number) => readRiskCollaborators(tx, projectId),
    collaboratorIds: (projectId: number, riskId: number) => readRiskCollaborators(tx, projectId, riskId).map(p => p.userId),
    listRisks: (projectId: number) => tx.select({ riskId: projectRisks.id, version: projectRisks.version,
      ownerUserId: projectRisks.ownerUserId, username: users.username, displayName: users.displayName })
      .from(projectRisks).leftJoin(users, eq(users.id, projectRisks.ownerUserId))
      .where(and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt))).all(),
    replaceCollaborators: (projectId: number, riskId: number, ids: number[], actorId: number) =>
      replaceRiskCollaborators(tx, projectId, riskId, ids, actorId),
  };
}

type RiskPeopleOperations = ReturnType<typeof createRiskPeopleOperations>;

export function readRiskPeople<T>(read: (operations: Pick<RiskPeopleOperations,
  "access" | "eligible" | "collaborators" | "listRisks">) => T): T {
  return database().transaction(tx => read(createRiskPeopleOperations(tx)));
}
