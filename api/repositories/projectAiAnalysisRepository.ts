import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { projectAiRuns, sourceDocumentExtractions, sourceDocuments } from "@db/schema";
import { getDb } from "../queries/connection";

/** Keep the original project scope, eligible statuses and newest-version order. */
export async function listReadyProjectAnalysisExtractions(projectId: number, sourceIds: number[]) {
  return getDb()
    .select({
      sourceId: sourceDocuments.id,
      status: sourceDocumentExtractions.status,
      version: sourceDocumentExtractions.version,
      content: sourceDocumentExtractions.contentText,
    })
    .from(sourceDocuments)
    .innerJoin(sourceDocumentExtractions,
      eq(sourceDocumentExtractions.sourceDocumentId, sourceDocuments.id))
    .where(and(
      eq(sourceDocuments.projectId, projectId),
      isNull(sourceDocuments.archivedAt),
      inArray(sourceDocuments.id, sourceIds),
      inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
    ))
    .orderBy(desc(sourceDocumentExtractions.version));
}

export async function createOrFindProjectAnalysisRun(input: {
  projectId: number;
  sourceScopeJson: number[];
  model: string;
  promptVersion: string;
  inputHash: string;
  baseMemoryRevision: number;
  createdBy: number;
}) {
  await getDb().insert(projectAiRuns).values(input).onConflictDoNothing();
  const rows = await getDb().select().from(projectAiRuns).where(and(
    eq(projectAiRuns.projectId, input.projectId),
    eq(projectAiRuns.inputHash, input.inputHash),
    eq(projectAiRuns.promptVersion, input.promptVersion)
  )).limit(1);
  return rows[0];
}

export async function resetFailedProjectAnalysisRun(runId: number) {
  return getDb().update(projectAiRuns).set({
    status: "pending",
    errorMessage: null,
    completedAt: null,
    updatedAt: new Date(),
  }).where(eq(projectAiRuns.id, runId));
}
