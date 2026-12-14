import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import type { ProjectActor } from "../../../domain/project/access";
import { processedReviewStatuses } from "../../../domain/project-ai/candidateRules";
import { projectAiCandidates as candidate, projectAiRuns as run, projects, sourceDocuments as source, users } from "../../schema";
import { getCatalogMember } from "./catalogRepository";

function historyReader(tx: AppTransaction, projectId: number) {
  const inProject = eq(candidate.projectId, projectId);
  const processed = inArray(candidate.status, processedReviewStatuses);
  return {
    account: (id: number) => tx.select({ id: users.id, role: users.role, status: users.status })
      .from(users).where(eq(users.id, id)).get(),
    project: (actor: ProjectActor) => tx.select({
      accessLevel: projects.accessLevel, ownerUserId: projects.ownerUserId,
    }).from(projects).where(and(eq(projects.id, projectId), projectScope(actor))).get(),
    member: (id: number) => getCatalogMember(tx, projectId, id),

    // Fetch referenced runs once, even when one run spans many candidate pages.
    batches: () => tx.select({
      id: run.id, createdAt: run.createdAt, startedAt: run.startedAt, completedAt: run.completedAt,
      sourceIds: run.sourceScopeJson, displayName: users.displayName, username: users.username,
    }).from(run)
      .leftJoin(users, eq(users.id, run.createdBy))
      .where(and(eq(run.projectId, projectId), inArray(run.id,
        tx.select({ id: candidate.aiRunId }).from(candidate).where(and(inProject, processed))
      )))
      .orderBy(desc(run.createdAt), desc(run.id)).all(),

    sources: () => tx.select({ id: source.id, title: source.title, archivedAt: source.archivedAt })
      .from(source).where(eq(source.projectId, projectId)).all(),

    // One row per processed candidate. Never join mutable business records or evidence.
    page: (beforeId?: number) => tx.select({
      id: candidate.id, runId: candidate.aiRunId, sourceId: candidate.sourceDocumentId,
      type: candidate.candidateType, status: candidate.status, payload: candidate.payloadJson,
      operation: candidate.operationType, targetType: candidate.targetEntityType, targetId: candidate.targetEntityId,
      mode: candidate.targetMode, entityType: candidate.acceptedEntityType, entityId: candidate.acceptedEntityId,
      reason: candidate.reviewReason, reviewedAt: candidate.reviewedAt,
      displayName: users.displayName, username: users.username,
    }).from(candidate)
      .innerJoin(run, and(eq(run.id, candidate.aiRunId), eq(run.projectId, projectId)))
      .innerJoin(source, and(eq(source.id, candidate.sourceDocumentId), eq(source.projectId, projectId)))
      .leftJoin(users, eq(users.id, candidate.reviewedBy))
      .where(and(inProject, processed, beforeId === undefined ? undefined : lt(candidate.id, beforeId)))
      .orderBy(desc(candidate.id)).limit(100).all(),
  };
}

export function readExportHistory<T>(projectId: number, read: (reader: ReturnType<typeof historyReader>) => T): T {
  return getDb().transaction(tx => read(historyReader(tx, projectId)));
}
