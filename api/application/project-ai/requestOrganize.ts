import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  createOrFindProjectOrganizeRun,
  findProjectOrganizeJob,
  listProjectOrganizeSources,
  resetFailedProjectOrganizeRun,
} from "@db/repositories/project-ai/organizeRepository";
import { enqueueBackgroundJob, retryFailedJob } from "../../services/backgroundJobs";
import { PROJECT_AI_PROMPT_VERSION } from "../../services/projectAiPrompt";

/**
 * The route checks schema, flags, audience, project edit access, model readiness
 * and expected revision before delegation. This is not an unchecked HTTP entry.
 * Keep this organizer's fingerprint and status behavior distinct from analysis.
 */
export async function requestProjectOrganize(input: {
  projectId: number;
  sourceDocumentIds: number[];
  expectedMemoryRevision: number;
  model: string;
  createdBy: number;
}) {
  const sourceIds = [...new Set(input.sourceDocumentIds)].sort((a, b) => a - b);
  const sources = await listProjectOrganizeSources(input.projectId, sourceIds);
  if (sources.length !== sourceIds.length)
    throw new TRPCError({ code: "BAD_REQUEST", message: "部分资料不存在或不属于当前项目" });
  const unsupported = sources.find(source =>
    source.externalUrl && !source.contentText && !source.storageKey
  );
  if (unsupported)
    throw new TRPCError({ code: "BAD_REQUEST",
      message: `资料《${unsupported.title}》是外部链接，请先粘贴正文或上传文件` });
  const inputHash = createHash("sha256").update(
    `${input.expectedMemoryRevision}|${sources.sort((a, b) => a.id - b.id)
      .map(source => `${source.id}:${source.version}:${source.fileSha256 ?? "text"}`).join("|")}`
  ).digest("hex");
  const { changes, run } = await createOrFindProjectOrganizeRun({
    projectId: input.projectId, sourceScopeJson: sourceIds,
    model: input.model, promptVersion: PROJECT_AI_PROMPT_VERSION, inputHash,
    baseMemoryRevision: input.expectedMemoryRevision, createdBy: input.createdBy,
  });
  if (!run)
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "无法创建AI整理批次" });
  const businessKey = `project-organize:${run.id}:${PROJECT_AI_PROMPT_VERSION}`;
  if (changes === 0 && ["done", "pending", "running", "parsing", "waiting_review"].includes(run.status)) {
    if (run.status !== "parsing") return run;
    if (await findProjectOrganizeJob(businessKey)) return run;
    // Preserve #123: repair only a parsing run whose original job is missing.
  }
  if (run.status === "failed") await resetFailedProjectOrganizeRun(run.id);
  const job = await enqueueBackgroundJob({
    jobType: "project_organize", businessKey, payload: { aiRunId: run.id },
    createdBy: input.createdBy, maxAttempts: 3,
  });
  if (job.status === "failed") await retryFailedJob(job.id);
  // As before, return the original run snapshot with only status overridden.
  return { ...run, status: "parsing" as const };
}
