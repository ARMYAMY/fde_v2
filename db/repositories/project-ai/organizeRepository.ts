import { TRPCError } from "@trpc/server";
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
  return getDb().transaction(tx => {
    // The earlier read can precede a concurrent recycle/purge. Check the JSON
    // source references again in the same write transaction that creates them.
    const active = tx.select({ id: sourceDocuments.id }).from(sourceDocuments).where(and(
      eq(sourceDocuments.projectId, input.projectId), inArray(sourceDocuments.id, input.sourceScopeJson),
      sql`${sourceDocuments.archivedAt} IS NULL`
    )).all();
    if (active.length !== new Set(input.sourceScopeJson).size)
      throw new TRPCError({ code: "CONFLICT", message: "资料状态已改变，请刷新后重新整理" });
    const inserted = tx.insert(projectAiRuns).values({
      ...input, status: "parsing",
    }).onConflictDoNothing().run();
    const run = tx.select().from(projectAiRuns).where(and(
      eq(projectAiRuns.projectId, input.projectId),
      eq(projectAiRuns.inputHash, input.inputHash),
      eq(projectAiRuns.promptVersion, input.promptVersion)
    )).limit(1).get();
    return { changes: inserted.changes, run };
  }, { behavior: "immediate" });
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
