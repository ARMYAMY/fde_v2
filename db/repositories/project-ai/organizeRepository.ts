import { and, eq, inArray, sql } from "drizzle-orm";
import { backgroundJobs, projectAiRuns, sourceDocuments } from "@db/schema";
import { getDb } from "../../../api/queries/connection";

/** Preserve the original project scope and archived-source filter. */
export async function listProjectOrganizeSources(projectId: number, sourceIds: number[]) {
  return getDb().select().from(sourceDocuments).where(and(
    eq(sourceDocuments.projectId, projectId),
    inArray(sourceDocuments.id, sourceIds),
    sql`${sourceDocuments.archivedAt} IS NULL`
  ));
}

/** Keep run creation separate from enqueueing, including partial-success recovery. */
export async function createOrFindProjectOrganizeRun(input: {
  projectId: number;
  sourceScopeJson: number[];
  model: string;
  promptVersion: string;
  inputHash: string;
  baseMemoryRevision: number;
  createdBy: number;
}) {
  const inserted = await getDb().insert(projectAiRuns).values({
    ...input, status: "parsing",
  }).onConflictDoNothing().run();
  const run = await getDb().select().from(projectAiRuns).where(and(
    eq(projectAiRuns.projectId, input.projectId),
    eq(projectAiRuns.inputHash, input.inputHash),
    eq(projectAiRuns.promptVersion, input.promptVersion)
  )).limit(1).then(rows => rows[0]);
  return { changes: inserted.changes, run };
}

export async function findProjectOrganizeJob(businessKey: string) {
  return getDb().select({ id: backgroundJobs.id }).from(backgroundJobs)
    .where(eq(backgroundJobs.businessKey, businessKey)).limit(1).then(rows => rows[0]);
}

export async function resetFailedProjectOrganizeRun(runId: number) {
  return getDb().update(projectAiRuns).set({
    status: "parsing", errorMessage: null, completedAt: null, updatedAt: new Date(),
  }).where(eq(projectAiRuns.id, runId));
}
