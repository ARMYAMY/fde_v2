import { and, isNull, desc, eq, inArray, sql } from "drizzle-orm";
import {
  projects, requirements, decisions, projectPlanItems, projectRisks,
  projectStakeholders, projectProgressUpdates, deliveryVersions,
  projectAiRuns, projectAiCandidates, sourceDocuments, sourceDocumentExtractions,
} from "@db/schema";
import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";
import { getDb, type AppTransaction } from "../../../api/queries/connection";

export type CandidateRun = typeof projectAiRuns.$inferSelect;
export type CandidateSourceExtraction = typeof sourceDocumentExtractions.$inferSelect;
export type CandidateKey = (projectId: number, candidate: ProjectAiCandidate) => string;

export async function findCandidateRun(aiRunId: number) {
  const runRows = await getDb()
    .select()
    .from(projectAiRuns)
    .where(eq(projectAiRuns.id, aiRunId))
    .limit(1);
  const run = runRows[0];
  return run;
}

export async function markCandidateRunRunning(aiRunId: number) {
  await getDb()
    .update(projectAiRuns)
    .set({ status: "running", startedAt: new Date(), updatedAt: new Date() })
    .where(eq(projectAiRuns.id, aiRunId));
}

export async function listCandidateSourceExtractions(projectId: number, sourceIds: number[]) {
  const rows = await getDb()
    .select({
      source: sourceDocuments,
      extraction: sourceDocumentExtractions,
    })
    .from(sourceDocuments)
    .innerJoin(
      sourceDocumentExtractions,
      and(
        eq(sourceDocumentExtractions.sourceDocumentId, sourceDocuments.id),
        inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
      )
    )
    .where(
      and(
        eq(sourceDocuments.projectId, projectId),
        isNull(sourceDocuments.archivedAt),
        inArray(sourceDocuments.id, sourceIds)
      )
    )
    .orderBy(desc(sourceDocumentExtractions.version));
  return rows;
}

export async function loadCandidateProjectContext(projectId: number) {
  return Promise.all([
    getDb()
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1),
    getDb()
      .select()
      .from(requirements)
      .where(and(isNull(requirements.deletedAt), eq(requirements.projectId, projectId))),
    getDb()
      .select()
      .from(decisions)
      .where(eq(decisions.projectId, projectId)),
    getDb()
      .select()
      .from(projectPlanItems)
      .where(and(isNull(projectPlanItems.deletedAt), eq(projectPlanItems.projectId, projectId))),
    getDb()
      .select()
      .from(projectRisks)
      .where(and(eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt))),
    getDb()
      .select()
      .from(projectStakeholders)
      .where(eq(projectStakeholders.projectId, projectId)),
    getDb()
      .select()
      .from(projectProgressUpdates)
      .where(eq(projectProgressUpdates.projectId, projectId))
      .orderBy(desc(projectProgressUpdates.occurredAt))
      .limit(20),
  ]);
}

export async function listPendingRequirementCandidates(projectId: number) {
  const pendingRequirements = await getDb()
    .select({
      id: projectAiCandidates.id,
      aiRunId: projectAiCandidates.aiRunId,
      sourceDocumentId: projectAiCandidates.sourceDocumentId,
      payloadJson: projectAiCandidates.payloadJson,
    })
    .from(projectAiCandidates)
    .innerJoin(sourceDocuments, and(eq(sourceDocuments.id, projectAiCandidates.sourceDocumentId),
      eq(sourceDocuments.projectId, projectId), isNull(sourceDocuments.archivedAt)))
    .where(
      and(
        eq(projectAiCandidates.projectId, projectId),
        eq(projectAiCandidates.candidateType, "requirement"),
        eq(projectAiCandidates.status, "pending")
      )
    )
    .orderBy(desc(projectAiCandidates.id))
    .limit(200);
  return pendingRequirements;
}

function findCandidateDuplicate(
  tx: AppTransaction,
  projectId: number,
  candidate: ProjectAiCandidate
): { type: string; id: number } | null {
  if (candidate.type === "project_profile") {
    const row = tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
      .get();
    return row ? { type: "project", id: row.id } : null;
  }
  if (candidate.type === "requirement") {
    const row = tx
      .select({ id: requirements.id })
      .from(requirements)
      .where(
        and(
          isNull(requirements.deletedAt),
          eq(requirements.projectId, projectId),
          eq(requirements.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "requirement", id: row.id } : null;
  }
  if (candidate.type === "decision") {
    const row = tx
      .select({ id: decisions.id })
      .from(decisions)
      .where(
        and(
          eq(decisions.projectId, projectId),
          eq(decisions.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "decision", id: row.id } : null;
  }
  if (candidate.type === "action_item") {
    const row = tx
      .select({ id: projectPlanItems.id })
      .from(projectPlanItems)
      .where(
        and(
          isNull(projectPlanItems.deletedAt),
          eq(projectPlanItems.projectId, projectId),
          eq(projectPlanItems.itemType, "task"),
          eq(projectPlanItems.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "project_task", id: row.id } : null;
  }
  if (candidate.type === "plan_phase") {
    const row = tx
      .select({ id: projectPlanItems.id })
      .from(projectPlanItems)
      .where(
        and(
          isNull(projectPlanItems.deletedAt),
          eq(projectPlanItems.projectId, projectId),
          eq(projectPlanItems.itemType, "phase"),
          eq(projectPlanItems.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "project_phase", id: row.id } : null;
  }
  if (candidate.type === "progress_update") {
    const row = tx
      .select({ id: projectProgressUpdates.id })
      .from(projectProgressUpdates)
      .where(
        and(
          eq(projectProgressUpdates.projectId, projectId),
          eq(projectProgressUpdates.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "project_progress", id: row.id } : null;
  }
  if (candidate.type === "risk") {
    const row = tx
      .select({ id: projectRisks.id })
      .from(projectRisks)
      .where(
        and(
          eq(projectRisks.projectId, projectId),
          eq(projectRisks.description, candidate.description),
          isNull(projectRisks.deletedAt)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "risk", id: row.id } : null;
  }
  if (candidate.type === "stakeholder") {
    const row = tx
      .select({ id: projectStakeholders.id })
      .from(projectStakeholders)
      .where(
        and(
          eq(projectStakeholders.projectId, projectId),
          eq(projectStakeholders.name, candidate.name),
          sql`${projectStakeholders.archivedAt} IS NULL`
        )
      )
      .limit(1)
      .get();
    return row ? { type: "stakeholder", id: row.id } : null;
  }
  if (candidate.type === "delivery_draft") {
    const row = tx
      .select({ id: deliveryVersions.id })
      .from(deliveryVersions)
      .where(
        and(
          eq(deliveryVersions.projectId, projectId),
          eq(deliveryVersions.versionNo, candidate.versionNo)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "delivery_version", id: row.id } : null;
  }
  return null;
}

/** Original candidate inserts and run completion remain one synchronous transaction.
 * The existing key function is supplied by the adapter, and runs inside this transaction.
 */
export function saveCandidateBatch(run: CandidateRun, accepted: ProjectAiCandidate[], makeDedupeKey: CandidateKey) {
  getDb().transaction(tx => {
    const activeSources = tx.select({id: sourceDocuments.id}).from(sourceDocuments)
      .where(and(eq(sourceDocuments.projectId, run.projectId), inArray(sourceDocuments.id, run.sourceScopeJson),
        isNull(sourceDocuments.archivedAt))).all();
    if (activeSources.length !== new Set(run.sourceScopeJson).size)
      throw Error("本次分析的资料已变更，请重新选择有效资料");
    for (const candidate of accepted) {
      const duplicate =
        (candidate.operation ?? "create") === "create"
          ? findCandidateDuplicate(tx, run.projectId, candidate)
          : null;
      tx.insert(projectAiCandidates)
        .values({
          projectId: run.projectId,
          aiRunId: run.id,
          candidateType: candidate.type,
          operationType: candidate.operation ?? "create",
          targetEntityType: candidate.targetEntityType ?? null,
          targetEntityId: candidate.targetEntityId ?? null,
          baseMemoryRevision: run.baseMemoryRevision,
          candidateKey: candidate.candidateKey ?? null,
          dependencyKeysJson: candidate.dependsOnKeys ?? [],
          payloadVersion: candidate.version,
          payloadJson: candidate as unknown as Record<string, unknown>,
          sourceDocumentId: candidate.sourceDocumentId,
          evidenceQuote: candidate.evidenceQuote,
          evidenceLocatorJson: candidate.evidenceLocator as Record<
            string,
            unknown
          >,
          duplicateOfType: duplicate?.type ?? null,
          duplicateOfId: duplicate?.id ?? null,
          dedupeKey: makeDedupeKey(run.projectId, candidate),
        })
        .onConflictDoNothing()
        .run();
    }
    tx.update(projectAiRuns)
      .set({
        status: "done",
        completedAt: new Date(),
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(projectAiRuns.id, run.id))
      .run();
  });
}

export async function markCandidateRunFailed(runId: number, error: unknown) {
  await getDb()
    .update(projectAiRuns)
    .set({
      status: "failed",
      errorMessage: String(
        error instanceof Error ? error.message : error
      ).slice(0, 2000),
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(projectAiRuns.id, runId));
}
