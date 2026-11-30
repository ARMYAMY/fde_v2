import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  createOrFindProjectAnalysisRun,
  listReadyProjectAnalysisExtractions,
  resetFailedProjectAnalysisRun,
} from "../../repositories/projectAiAnalysisRepository";
import { enqueueBackgroundJob, retryFailedJob } from "../../services/backgroundJobs";
import { PROJECT_AI_PROMPT_VERSION } from "../../services/projectAiPrompt";

/**
 * The existing route performs schema, feature, audience, scoped edit access and
 * model-readiness checks before delegation. Do not expose this as an unchecked
 * HTTP entry. Preserve run/job partial success and the original response snapshot.
 */
export async function requestProjectAnalysis(input: {
  projectId: number;
  sourceDocumentIds: number[];
  model: string;
  baseMemoryRevision: number;
  createdBy: number;
}) {
  const sourceIds = [...new Set(input.sourceDocumentIds)].sort((a, b) => a - b);
  const rows = await listReadyProjectAnalysisExtractions(input.projectId, sourceIds);
  const latest = new Map<number, (typeof rows)[number]>();
  for (const row of rows)
    if (!latest.has(row.sourceId)) latest.set(row.sourceId, row);
  if (latest.size !== sourceIds.length)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "请先完成全部资料解析，并确认低置信度OCR结果",
    });
  const inputHash = createHash("sha256")
    .update(sourceIds.map(id =>
      `${id}:${latest.get(id)!.version}:${createHash("sha256")
        .update(latest.get(id)!.content ?? "").digest("hex")}`
    ).join("|"))
    .digest("hex");
  const run = await createOrFindProjectAnalysisRun({
    projectId: input.projectId,
    sourceScopeJson: sourceIds,
    model: input.model,
    promptVersion: PROJECT_AI_PROMPT_VERSION,
    inputHash,
    baseMemoryRevision: input.baseMemoryRevision,
    createdBy: input.createdBy,
  });
  if (run.status === "failed") await resetFailedProjectAnalysisRun(run.id);
  const job = await enqueueBackgroundJob({
    jobType: "project_candidate_extract",
    businessKey: `project-candidates:${run.id}:${PROJECT_AI_PROMPT_VERSION}`,
    payload: { aiRunId: run.id },
    createdBy: input.createdBy,
    maxAttempts: 3,
  });
  if (job.status === "failed") await retryFailedJob(job.id);
  return { ...run, status: run.status === "failed" ? "pending" : run.status };
}
