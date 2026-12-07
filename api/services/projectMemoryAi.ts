import { resolveEvidenceLocator } from "../../domain/project-ai/candidateRules";
import { candidateDedupeKey } from "../core/project-ai/candidateDedupeKey";
import path from "node:path";
import { and, isNull, desc, eq, inArray, sql } from "drizzle-orm";
import {
  backgroundJobs,
  decisions,
  evidenceLinks,
  projectAiCandidates,
  projectAiRuns,
  projectPlanItems,
  projectProgressUpdates,
  projectRisks,
  projectStakeholders,
  projectSummaries,
  projects,
  requirements,
  sourceDocumentExtractions,
  sourceDocuments,
} from "@db/schema";
import {
  ProjectSummarySchema,
  type ProjectAiCandidate,
} from "@contracts/projectMemoryAi";
import {
  acceptCandidate,
  acceptCandidatesBatch,
  commitReviewBatch,
} from "../application/project-ai/reviewCandidates";
import {
  reviewTransactionFor,
  validateStoredReviewDependencies,
} from "../../db/repositories/project-ai/reviewRepository";
import { extractProjectCandidates } from "../application/project-ai/extractCandidates";
import { env } from "../lib/env";
import { INVALID_PDF_CODE, INVALID_PDF_MESSAGE, isInvalidPdfStructure, spreadsheetFailure } from "@contracts/documentParsing";
import { NonRetryableJobError } from "./backgroundJobs";
import { chatJson, LLM_CONFIG } from "../lib/llm";
import type { AppTransaction } from "../queries/connection";
import { projectFileRoot } from "../routes/projectFiles";
import { database, writeMemoryChange } from "./projectMemoryAccess";
import { PARSER_VERSION } from "./documentParserConstants";
import { parseInChildProcess } from "./documentParserProcess";
import { rebuildProjectMemorySearch } from "./projectMemorySearch";
import { PROJECT_AI_PROMPT_VERSION } from "./projectAiPrompt";
import {
  validatePlanCoverage,
  type PlanCoverage,
  type PlanCoverageCandidate,
} from "@contracts/projectPlanCoverage";
import {
  PROJECT_SUMMARY_PROMPT_VERSION,
  projectSummaryMessages,
} from "./projectSummaryPrompt";

export { PROJECT_AI_PROMPT_VERSION };
export { PROJECT_SUMMARY_PROMPT_VERSION };
export { PARSER_VERSION };
export { validatePlanCoverage };
export type { PlanCoverage, PlanCoverageCandidate };

export { candidateReviewPayload, quoteExists } from "../../domain/project-ai/candidateRules";
export { candidateDedupeKey };

export async function handleDocumentParseJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  const extractionId = Number(payload.extractionId);
  const rows = await database()
    .select({ extraction: sourceDocumentExtractions, source: sourceDocuments })
    .from(sourceDocumentExtractions)
    .innerJoin(
      sourceDocuments,
      eq(sourceDocuments.id, sourceDocumentExtractions.sourceDocumentId)
    )
    .where(eq(sourceDocumentExtractions.id, extractionId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("解析记录不存在");
  try {
    await progress(5, "准备解析");
    let parsed;
    if (row.source.contentText) {
      parsed = {
        text: row.source.contentText.slice(0, 300_000),
        parserType: "plain_text",
        confidence: null,
        pageCount: null,
        sheetNames: null,
        locators: [
          {
            kind: "text",
            start: 0,
            end: Math.min(row.source.contentText.length, 300_000),
          },
        ],
        requiresReview: false,
      };
    } else if (row.source.storageKey) {
      const root = projectFileRoot();
      const fullPath = path.resolve(root, row.source.storageKey);
      if (!fullPath.startsWith(root + path.sep))
        throw new Error("无效的文件存储路径");
      await progress(15, "本地解析文件");
      parsed = await parseInChildProcess(fullPath);
    } else {
      throw new Error(
        row.source.externalUrl
          ? "外部链接不会自动抓取，请粘贴正文或上传文件"
          : "资料没有可解析正文"
      );
    }
    await progress(90, "保存解析结果");
    await database()
      .update(sourceDocumentExtractions)
      .set({
        status: parsed.requiresReview ? "needs_review" : "ready",
        contentText: parsed.text,
        parserType: parsed.parserType,
        parserVersion: PARSER_VERSION,
        locatorJson: { items: parsed.locators },
        confidence: parsed.confidence,
        pageCount: parsed.pageCount,
        sheetNamesJson: parsed.sheetNames,
        characterCount: parsed.text.length,
        requiresReview: parsed.requiresReview ? 1 : 0,
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(sourceDocumentExtractions.id, extractionId));
    return {
      extractionId,
      status: parsed.requiresReview ? "needs_review" : "ready",
      characterCount: parsed.text.length,
    };
  } catch (error) {
    const invalidPdf = isInvalidPdfStructure(error);
    const spreadsheet = spreadsheetFailure(error);
    await database()
      .update(sourceDocumentExtractions)
      .set({
        status: "failed",
        errorCode: spreadsheet?.code ?? (invalidPdf ? INVALID_PDF_CODE : String(error instanceof Error ? error.message : error).slice(
          0,
          100
        )),
        errorMessage: spreadsheet?.message ?? (invalidPdf ? INVALID_PDF_MESSAGE : String(
          error instanceof Error ? error.message : error
        ).slice(0, 1000)),
        updatedAt: new Date(),
      })
      .where(eq(sourceDocumentExtractions.id, extractionId));
    if (spreadsheet) {
      const detail = `《${row.source.originalFileName || row.source.title}》：${spreadsheet.message}`;
      throw spreadsheet.code === "SPREADSHEET_READ_FAILED"
        ? new Error(detail) : new NonRetryableJobError(detail);
    }
    throw invalidPdf ? new NonRetryableJobError(INVALID_PDF_MESSAGE) : error;
  }
}

export async function handleProjectOrganizeJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  const aiRunId = Number(payload.aiRunId);
  const run = await database()
    .select()
    .from(projectAiRuns)
    .where(eq(projectAiRuns.id, aiRunId))
    .limit(1)
    .then(rows => rows[0]);
  if (!run) throw new Error("AI整理批次不存在");
  const sources = await database()
    .select()
    .from(sourceDocuments)
    .where(
      and(
        eq(sourceDocuments.projectId, run.projectId),
        inArray(sourceDocuments.id, run.sourceScopeJson)
      )
    );
  if (sources.length !== run.sourceScopeJson.length)
    throw new Error("部分项目资料不存在或不属于当前项目");

  const failParsing = async (error: unknown) => {
    await database().update(projectAiRuns).set({
      status: "failed",
      errorMessage: String(error instanceof Error ? error.message : error).slice(0, 2000),
      completedAt: new Date(), updatedAt: new Date(),
    }).where(and(eq(projectAiRuns.id, run.id), sql`${projectAiRuns.status} <> 'done'`));
  };

  await database()
    .update(projectAiRuns)
    .set({
      status: "parsing",
      startedAt: run.startedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(eq(projectAiRuns.id, run.id));

  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    const latest = await database()
      .select()
      .from(sourceDocumentExtractions)
      .where(eq(sourceDocumentExtractions.sourceDocumentId, source.id))
      .orderBy(desc(sourceDocumentExtractions.version))
      .limit(1)
      .then(rows => rows[0]);
    let extraction = latest;
    if (extraction?.status === "failed" &&
        extraction.parserVersion === PARSER_VERSION &&
        extraction.fileSha256 === (source.fileSha256 ?? null) &&
        (isInvalidPdfStructure(extraction.errorCode) || isInvalidPdfStructure(extraction.errorMessage))) {
      const error = new NonRetryableJobError(INVALID_PDF_MESSAGE);
      await failParsing(error);
      throw error;
    }
    const reusable =
      extraction &&
      extraction.parserVersion === PARSER_VERSION &&
      extraction.fileSha256 === (source.fileSha256 ?? null) &&
      ["ready", "confirmed", "needs_review"].includes(extraction.status);
    if (!reusable) {
      extraction = await database()
        .insert(sourceDocumentExtractions)
        .values({
          sourceDocumentId: source.id,
          version: (latest?.version ?? 0) + 1,
          status: "pending",
          parserType: "detecting",
          parserVersion: PARSER_VERSION,
          fileSha256: source.fileSha256 ?? null,
        })
        .returning()
        .then(rows => rows[0]);
      try {
        await handleDocumentParseJob(
        { extractionId: extraction.id },
        (value, step) =>
          progress(
            Math.min(
              60,
              Math.round(((index + value / 100) / sources.length) * 60)
            ),
            `解析资料 ${index + 1}/${sources.length}：${step}`
          )
        );
      } catch (error) {
        await failParsing(error);
        throw error;
      }
      extraction = await database()
        .select()
        .from(sourceDocumentExtractions)
        .where(eq(sourceDocumentExtractions.id, extraction.id))
        .limit(1)
        .then(rows => rows[0]);
    }
    if (extraction.status === "needs_review") {
      await database()
        .update(projectAiRuns)
        .set({ status: "waiting_review", updatedAt: new Date() })
        .where(eq(projectAiRuns.id, run.id));
      await progress(60, "等待确认低置信度解析结果");
      return {
        aiRunId: run.id,
        status: "waiting_review",
        sourceDocumentId: source.id,
      };
    }
  }

  await progress(65, "全部资料解析完成，开始增量分析");
  return handleCandidateExtractJob({ aiRunId: run.id }, (value, step) =>
    progress(65 + Math.round(value * 0.35), step)
  );
}

export async function handleCandidateExtractJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  return extractProjectCandidates(payload, progress, {
    resolveEvidenceLocator,
    candidateDedupeKey,
  });
}

type AcceptProjectCandidateInput = {
  candidate: typeof projectAiCandidates.$inferSelect;
  project: typeof projects.$inferSelect;
  actorId: number;
  payload: ProjectAiCandidate;
  targetMode?: "draft" | "confirm";
  phaseId?: number;
  ownerUserId?: number | null;
  deliveryRequirementIds?: number[];
  batchKey?: string | null;
};

function reviewTransactions(project: typeof projects.$inferSelect) {
  return reviewTransactionFor(
    project,
    writeMemoryChange,
    PROJECT_SUMMARY_PROMPT_VERSION
  );
}

export function acceptProjectCandidate(input: AcceptProjectCandidateInput) {
  return acceptCandidate(
    input,
    reviewTransactions(input.project),
    env.featureProjectDelivery
  );
}

export function acceptProjectCandidatesBatch(input: {
  project: typeof projects.$inferSelect;
  actorId: number;
  items: Array<{
    candidate: typeof projectAiCandidates.$inferSelect;
    payload: ProjectAiCandidate;
  }>;
  targetMode?: "draft" | "confirm";
  phaseId?: number;
  ownerUserId?: number | null;
  batchKey?: string | null;
}) {
  return acceptCandidatesBatch(
    input,
    reviewTransactions(input.project),
    env.featureProjectDelivery
  );
}

export function commitProjectReviewBatch(input: {
  project: typeof projects.$inferSelect;
  actorId: number;
  aiRunId: number;
  items: Array<{
    candidate: typeof projectAiCandidates.$inferSelect;
    payload: ProjectAiCandidate;
    targetMode?: "draft" | "confirm";
    phaseId?: number;
    ownerUserId?: number | null;
  }>;
}) {
  return commitReviewBatch(
    input,
    reviewTransactions(input.project),
    env.featureProjectDelivery
  );
}

export function validateProjectReviewDependencies(
  tx: AppTransaction,
  projectId: number,
  items: Array<{ payload: ProjectAiCandidate; phaseId?: number }>
) {
  validateStoredReviewDependencies(
    tx,
    projectId,
    items,
    env.featureProjectDelivery
  );
}

export function attachProjectCandidateEvidence(input: {
  candidate: typeof projectAiCandidates.$inferSelect;
  project: typeof projects.$inferSelect;
  actorId: number;
  payload: ProjectAiCandidate;
  entityType: string;
  entityId: number;
}) {
  return database().transaction(tx => {
    let exists: { id: number } | undefined;
    if (input.entityType === "requirement") {
      exists = tx
        .select({ id: requirements.id })
        .from(requirements)
        .where(
          and(
            isNull(requirements.deletedAt),
            eq(requirements.id, input.entityId),
            eq(requirements.projectId, input.project.id)
          )
        )
        .get();
    } else if (input.entityType === "decision") {
      exists = tx
        .select({ id: decisions.id })
        .from(decisions)
        .where(
          and(
            eq(decisions.id, input.entityId),
            eq(decisions.projectId, input.project.id)
          )
        )
        .get();
    } else if (
      input.entityType === "project_phase" ||
      input.entityType === "project_task"
    ) {
      exists = tx
        .select({ id: projectPlanItems.id })
        .from(projectPlanItems)
        .where(
          and(
            isNull(projectPlanItems.deletedAt),
            eq(projectPlanItems.id, input.entityId),
            eq(projectPlanItems.projectId, input.project.id),
            eq(
              projectPlanItems.itemType,
              input.entityType === "project_phase" ? "phase" : "task"
            )
          )
        )
        .get();
    } else if (input.entityType === "project_progress") {
      exists = tx
        .select({ id: projectProgressUpdates.id })
        .from(projectProgressUpdates)
        .where(
          and(
            eq(projectProgressUpdates.id, input.entityId),
            eq(projectProgressUpdates.projectId, input.project.id)
          )
        )
        .get();
    } else if (input.entityType === "project") {
      exists = tx
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.id, input.entityId),
            eq(projects.id, input.project.id)
          )
        )
        .get();
    } else if (input.entityType === "risk") {
      exists = tx
        .select({ id: projectRisks.id })
        .from(projectRisks)
        .where(
          and(
            eq(projectRisks.id, input.entityId),
            eq(projectRisks.projectId, input.project.id)
          )
        )
        .get();
    } else if (input.entityType === "stakeholder") {
      exists = tx
        .select({ id: projectStakeholders.id })
        .from(projectStakeholders)
        .where(
          and(
            eq(projectStakeholders.id, input.entityId),
            eq(projectStakeholders.projectId, input.project.id)
          )
        )
        .get();
    }
    if (!exists) throw new Error("要关联的正式对象不存在或不属于该项目");
    if (input.entityType === "requirement" || input.entityType === "decision") {
      tx.insert(evidenceLinks)
        .values({
          projectId: input.project.id,
          entityType: input.entityType,
          entityId: input.entityId,
          sourceDocumentId: input.payload.sourceDocumentId,
          createdBy: input.actorId,
        })
        .onConflictDoNothing()
        .run();
    }
    const nextRevision = writeMemoryChange(tx, {
      project: input.project,
      actorId: input.actorId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: `${input.entityType}.ai_evidence_attached`,
      eventType:
        input.entityType === "project_task"
          ? "project_state"
          : input.entityType,
      title: "AI候选证据已关联到现有项目内容",
      summary: "已补充来源资料，原文证据请在资料详情中查看。",
      uniqueKey: `project-ai-candidate:${input.candidate.id}:attached:${input.entityType}:${input.entityId}`,
    });
    const updated = tx
      .update(projectAiCandidates)
      .set({
        status: "accepted",
        targetMode: "attach_evidence",
        payloadJson: input.payload as unknown as Record<string, unknown>,
        acceptedEntityType: input.entityType,
        acceptedEntityId: input.entityId,
        reviewedBy: input.actorId,
        reviewedAt: new Date(),
        version: sql`${projectAiCandidates.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(projectAiCandidates.id, input.candidate.id),
          eq(projectAiCandidates.status, "pending"),
          eq(projectAiCandidates.version, input.candidate.version)
        )
      )
      .run();
    if (updated.changes !== 1) throw new Error("候选已被其他人处理");
    tx.insert(backgroundJobs)
      .values({
        jobType: "project_summary_generate",
        businessKey: `project-summary:${input.project.id}:${nextRevision}:${PROJECT_SUMMARY_PROMPT_VERSION}`,
        payloadJson: {
          projectId: input.project.id,
          memoryRevision: nextRevision,
        },
        createdBy: input.actorId,
      })
      .onConflictDoNothing()
      .run();
    return {
      entityType: input.entityType,
      entityId: input.entityId,
      nextRevision,
    };
  });
}

export async function handleSummaryJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  const projectId = Number(payload.projectId);
  const memoryRevision = Number(payload.memoryRevision);
  if (
    !Number.isSafeInteger(projectId) ||
    projectId <= 0 ||
    !Number.isSafeInteger(memoryRevision) ||
    memoryRevision < 0
  )
    throw new Error("无效的项目ID或摘要修订号");

  const leaseLost = new Error("摘要任务执行权已失效");
  if (!(await progress(5, "核对摘要任务"))) throw leaseLost;

  // Read the revision and all facts in one SQLite snapshot. An old queued job
  // must not read today's facts and label them with yesterday's revision.
  const snapshot = database().transaction(tx => {
    const project = tx
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .get();
    if (!project) throw new Error("项目不存在");
    const existing = tx
      .select()
      .from(projectSummaries)
      .where(
        and(
          eq(projectSummaries.projectId, projectId),
          eq(projectSummaries.memoryRevision, memoryRevision)
        )
      )
      .get();
    if (existing?.status === "done") return { kind: "completed" as const };
    if (project.memoryRevision !== memoryRevision)
      return { kind: "stale_revision" as const };
    const reqs = tx
      .select()
      .from(requirements)
      .where(
        and(
          isNull(requirements.deletedAt),
          eq(requirements.projectId, projectId),
          inArray(requirements.status, [
            "confirmed",
            "in_progress",
            "delivered",
          ])
        )
      )
      .all();
    const decs = tx
      .select()
      .from(decisions)
      .where(
        and(
          eq(decisions.projectId, projectId),
          eq(decisions.status, "confirmed")
        )
      )
      .all();
    const tasks = tx
      .select()
      .from(projectPlanItems)
      .where(
        and(
          isNull(projectPlanItems.deletedAt),
          eq(projectPlanItems.projectId, projectId),
          eq(projectPlanItems.itemType, "task")
        )
      )
      .all();
    const risks = tx
      .select()
      .from(projectRisks)
      .where(
        and(
          eq(projectRisks.projectId, projectId),
          inArray(projectRisks.status, ["open", "mitigating"])
        )
      )
      .all();
    const stakeholders = tx
      .select()
      .from(projectStakeholders)
      .where(
        and(
          eq(projectStakeholders.projectId, projectId),
          sql`${projectStakeholders.archivedAt} IS NULL`
        )
      )
      .all();
    const progressUpdates = tx
      .select()
      .from(projectProgressUpdates)
      .where(eq(projectProgressUpdates.projectId, projectId))
      .orderBy(desc(projectProgressUpdates.occurredAt))
      .limit(20)
      .all();
    tx.insert(projectSummaries)
      .values({
        projectId,
        memoryRevision,
        status: "pending",
        model: LLM_CONFIG.model,
        promptVersion: PROJECT_SUMMARY_PROMPT_VERSION,
      })
      .onConflictDoUpdate({
        target: [projectSummaries.projectId, projectSummaries.memoryRevision],
        set: {
          status: "pending",
          model: LLM_CONFIG.model,
          promptVersion: PROJECT_SUMMARY_PROMPT_VERSION,
          errorMessage: null,
          completedAt: null,
        },
      })
      .run();
    return {
      kind: "ready" as const,
      project,
      reqs,
      decs,
      tasks,
      risks,
      stakeholders,
      progressUpdates,
    };
  });
  if (snapshot.kind !== "ready")
    return { projectId, memoryRevision, skipped: snapshot.kind };
  const { project, reqs, decs, tasks, risks, stakeholders, progressUpdates } =
    snapshot;
  try {
    if (!(await progress(20, "读取已确认项目事实")))
      throw leaseLost;
    const facts = {
      background: project.background ?? "",
      objective: project.objective ?? "",
      scope: project.scope ?? "",
      currentSituation: project.currentSituation ?? "",
      requirements: reqs,
      decisions: decs,
      tasks,
      risks,
      stakeholders,
      progressUpdates,
    };
    const summary = await chatJson(
      projectSummaryMessages(facts),
      ProjectSummarySchema,
      { temperature: 0.1, maxTokens: 4000 }
    );
    if (!(await progress(85, "保存摘要版本")))
      throw leaseLost;
    database().transaction(tx => {
      const saved = tx
        .update(projectSummaries)
        .set({
          status: "done",
          summaryJson: summary,
          evidenceJson: [
            ...reqs.map(v => ({ type: "requirement", id: v.id })),
            ...decs.map(v => ({ type: "decision", id: v.id })),
            ...tasks.map(v => ({ type: "project_task", id: v.id })),
            ...risks.map(v => ({ type: "risk", id: v.id })),
            ...stakeholders.map(v => ({ type: "stakeholder", id: v.id })),
            ...progressUpdates.map(v => ({
              type: "project_progress",
              id: v.id,
            })),
          ],
          errorMessage: null,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(projectSummaries.projectId, projectId),
            eq(projectSummaries.memoryRevision, memoryRevision),
            sql`${projectSummaries.status} <> 'done'`
          )
        )
        .run();
      // A retried or late worker cannot replace a successfully saved version.
      if (saved.changes !== 1) return;
      if (project.memoryRevision === memoryRevision)
        tx.update(projects)
          .set({
            summaryStatus: "current",
            summaryGeneratedFromRevision: memoryRevision,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projects.id, projectId),
              eq(projects.memoryRevision, memoryRevision)
            )
          )
          .run();
      tx.insert(backgroundJobs)
        .values({
          jobType: "project_search_index",
          businessKey: `project-search:${projectId}:${memoryRevision}`,
          payloadJson: { projectId, memoryRevision },
        })
        .onConflictDoNothing()
        .run();
    });
    return { projectId, memoryRevision };
  } catch (error) {
    // A replacement worker owns this version now. Do not mark its pending
    // result failed merely because this older execution lost its lease.
    if (error === leaseLost) throw error;
    try {
      if (!(await progress(90, "记录摘要失败"))) throw leaseLost;
    } catch {
      // A late provider error must not mark another execution's work failed.
      throw error;
    }
    await database()
      .update(projectSummaries)
      .set({
        status: "failed",
        errorMessage: String(
          error instanceof Error ? error.message : error
        ).slice(0, 2000),
        completedAt: new Date(),
      })
      .where(
        and(
          eq(projectSummaries.projectId, projectId),
          eq(projectSummaries.memoryRevision, memoryRevision),
          sql`${projectSummaries.status} <> 'done'`
        )
      );
    throw error;
  }
}

export async function handleSearchIndexJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  const projectId = Number(payload.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0)
    throw new Error("无效的项目ID");
  await progress(20, "整理可检索项目事实");
  const result = rebuildProjectMemorySearch(projectId);
  await progress(95, "项目搜索索引已更新");
  return { projectId, ...result };
}

export const workspaceAiJobHandlers = {
  document_parse: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleDocumentParseJob(job.payloadJson, progress),
  project_candidate_extract: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleCandidateExtractJob(job.payloadJson, progress),
  project_organize: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleProjectOrganizeJob(job.payloadJson, progress),
  project_summary_generate: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleSummaryJob(job.payloadJson, progress),
  project_search_index: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleSearchIndexJob(job.payloadJson, progress),
};
