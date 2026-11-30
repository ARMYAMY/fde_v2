import { createHash } from "node:crypto";
import path from "node:path";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import {
  backgroundJobs,
  decisionOptions,
  decisions,
  deliveryArtifacts,
  deliveryRequirementLinks,
  deliveryVersions,
  evidenceLinks,
  projectAiCandidates,
  projectAiRuns,
  projectPlanItems,
  projectProgressUpdates,
  projectRisks,
  projectStakeholders,
  projectTaskRequirementLinks,
  projectSummaries,
  projects,
  requirementRevisions,
  requirements,
  sourceDocumentExtractions,
  sourceDocuments,
} from "@db/schema";
import {
  ProjectSummarySchema,
  type ProjectAiCandidate,
} from "@contracts/projectMemoryAi";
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

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const normalize = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ");

export function candidateReviewPayload(payload: Record<string, unknown>) {
  const display = { ...payload };
  delete display.evidenceQuote;
  delete display.evidenceLocator;
  return display;
}

export function candidateDedupeKey(
  projectId: number,
  candidate: ProjectAiCandidate
) {
  const stableCandidate = { ...candidate } as Record<string, unknown>;
  delete stableCandidate.candidateKey;
  delete stableCandidate.dependsOnKeys;
  const material = {
    ...stableCandidate,
    ...(candidate.type === "action_item" ? { phaseCandidateKey: null } : {}),
    evidenceQuote: normalize(candidate.evidenceQuote),
  };
  return hash(`${projectId}|${candidate.type}|${canonical(material)}`);
}

export function quoteExists(text: string, quote: string) {
  return normalize(text).includes(normalize(quote));
}

function resolveEvidenceLocator(
  extraction: typeof sourceDocumentExtractions.$inferSelect,
  quote: string
) {
  const text = extraction.contentText ?? "";
  const exactStart = text.indexOf(quote);
  const items =
    (
      extraction.locatorJson as {
        items?: Array<Record<string, unknown>>;
      } | null
    )?.items ?? [];
  if (extraction.parserType === "spreadsheet") {
    const needle = normalize(quote);
    if (!needle) return null;
    const lines = text.split("\n");
    const matches = items.filter((item, index) => {
      const row = typeof item.start === "number" && typeof item.end === "number"
        ? text.slice(item.start, item.end)
        : lines.length === items.length ? lines[index] : "";
      return normalize(row).includes(needle);
    });
    return matches.length === 1 ? matches[0] : null;
  }
  if (exactStart >= 0) {
    const exactEnd = exactStart + quote.length;
    const located = items.find(
      item =>
        typeof item.start === "number" &&
        typeof item.end === "number" &&
        exactStart >= item.start &&
        exactEnd <= item.end
    );
    return located ?? { kind: "text", start: exactStart, end: exactEnd };
  }
  if (extraction.parserType === "image_ocr" && quoteExists(text, quote))
    return items[0] ?? { kind: "image", block: 0 };
  return null;
}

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

function nextCode(
  tx: AppTransaction,
  table:
    | typeof requirements
    | typeof decisions
    | typeof projectRisks
    | typeof projectPlanItems,
  projectId: number,
  prefix: string
) {
  const row = tx
    .select({ code: table.code })
    .from(table)
    .where(and(eq(table.projectId, projectId), like(table.code, `${prefix}-%`)))
    .orderBy(desc(table.code))
    .limit(1)
    .get() as { code: string } | undefined;
  const value = row
    ? Number.parseInt(row.code.slice(prefix.length + 1), 10) + 1
    : 1;
  return `${prefix}-${String(Number.isFinite(value) ? value : 1).padStart(3, "0")}`;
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

function acceptProjectCandidateInTransaction(
  tx: AppTransaction,
  input: AcceptProjectCandidateInput
) {
  let entityType: string = input.payload.type;
  let entityId = 0;
  let title = "";
  let projectPatch:
    | Partial<
        Pick<
          typeof projects.$inferInsert,
          "background" | "objective" | "scope" | "currentSituation"
        >
      >
    | undefined;
  if (input.payload.type === "project_profile") {
    entityType = "project";
    entityId = input.project.id;
    projectPatch = {
      background: input.payload.background,
      objective: input.payload.objective,
      scope: input.payload.scope,
      currentSituation: input.payload.currentSituation,
    };
    title = "更新项目概览";
  } else if (input.payload.type === "requirement") {
    const confirmed = input.targetMode === "confirm";
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(requirements)
            .where(
              and(
                eq(requirements.id, input.payload.targetEntityId),
                eq(requirements.projectId, input.project.id)
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的需求不存在，请重新分析或改为新建");
    const row = existing
      ? tx
          .update(requirements)
          .set({
            title: input.payload.title,
            customerStatement: input.payload.customerStatement,
            businessValue: input.payload.businessValue,
            priority: input.payload.priority,
            version: sql`${requirements.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(requirements.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(requirements)
          .values({
            projectId: input.project.id,
            code: nextCode(tx, requirements, input.project.id, "REQ"),
            title: input.payload.title,
            customerStatement: input.payload.customerStatement,
            businessValue: input.payload.businessValue,
            priority: input.payload.priority,
            status: confirmed ? "confirmed" : "proposed",
            confirmationNote: confirmed ? "由项目负责人确认AI候选" : null,
            confirmedBy: confirmed ? input.actorId : null,
            confirmedAt: confirmed ? new Date() : null,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    if (existing)
      tx.insert(requirementRevisions)
        .values({
          requirementId: existing.id,
          revision: existing.version + 1,
          beforeJson: {
            title: existing.title,
            customerStatement: existing.customerStatement,
            businessValue: existing.businessValue,
            priority: existing.priority,
          },
          afterJson: {
            title: row.title,
            customerStatement: row.customerStatement,
            businessValue: row.businessValue,
            priority: row.priority,
          },
          changeReason: "负责人确认AI增量更新",
          changedBy: input.actorId,
        })
        .run();
    entityId = row.id;
    title = `${existing ? "更新" : confirmed ? "确认" : "保存"}需求：${row.code} ${row.title}`;
  } else if (input.payload.type === "decision") {
    const confirmed = input.targetMode === "confirm";
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(decisions)
            .where(
              and(
                eq(decisions.id, input.payload.targetEntityId),
                eq(decisions.projectId, input.project.id)
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的决策不存在，请重新分析或改为新建");
    if (existing && existing.status !== "proposed")
      throw new Error("已确认决策不能被AI直接覆盖，请新建替代决策或补充证据");
    const row = existing
      ? tx
          .update(decisions)
          .set({
            title: input.payload.title,
            problem: input.payload.problem,
            finalChoice: input.payload.finalChoice,
            rationale: input.payload.rationale,
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(decisions.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(decisions)
          .values({
            projectId: input.project.id,
            code: nextCode(tx, decisions, input.project.id, "DEC"),
            title: input.payload.title,
            problem: input.payload.problem,
            finalChoice: input.payload.finalChoice,
            rationale: input.payload.rationale,
            status: confirmed ? "confirmed" : "proposed",
            confirmationNote: confirmed ? "由项目负责人确认AI候选" : null,
            confirmedBy: confirmed ? input.actorId : null,
            confirmedAt: confirmed ? new Date() : null,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    if (existing)
      tx.delete(decisionOptions)
        .where(eq(decisionOptions.decisionId, existing.id))
        .run();
    for (const option of input.payload.options)
      tx.insert(decisionOptions)
        .values({
          decisionId: row.id,
          title: option.title,
          pros: option.pros,
          cons: option.cons,
          rejectionReason: option.rejectionReason,
        })
        .run();
    entityId = row.id;
    title = `${existing ? "更新" : confirmed ? "确认" : "保存"}决策：${row.code} ${row.title}`;
  } else if (input.payload.type === "plan_phase") {
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.id, input.payload.targetEntityId),
                eq(projectPlanItems.projectId, input.project.id),
                eq(projectPlanItems.itemType, "phase")
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的项目阶段不存在，请重新分析或改为新建");
    const row = existing
      ? tx
          .update(projectPlanItems)
          .set({
            title: input.payload.title,
            description: input.payload.description,
            plannedStartDate: input.payload.plannedStartDate,
            plannedEndDate: input.payload.plannedEndDate,
            expectedOutcome: input.payload.expectedOutcome,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectPlanItems.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(projectPlanItems)
          .values({
            projectId: input.project.id,
            itemType: "phase",
            code: nextCode(tx, projectPlanItems, input.project.id, "PHASE"),
            title: input.payload.title,
            description: input.payload.description,
            plannedStartDate: input.payload.plannedStartDate,
            plannedEndDate: input.payload.plannedEndDate,
            expectedOutcome: input.payload.expectedOutcome,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    entityType = "project_phase";
    entityId = row.id;
    title = `${existing ? "更新" : "创建"}项目阶段：${row.code} ${row.title}`;
  } else if (input.payload.type === "action_item") {
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.id, input.payload.targetEntityId),
                eq(projectPlanItems.projectId, input.project.id),
                eq(projectPlanItems.itemType, "task")
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的项目任务不存在，请重新分析或改为新建");
    const resolvedPhaseId = input.phaseId ?? existing?.parentId ?? undefined;
    if (!resolvedPhaseId) throw new Error("行动项确认时必须选择项目阶段");
    const phase = tx
      .select()
      .from(projectPlanItems)
      .where(
        and(
          eq(projectPlanItems.id, resolvedPhaseId),
          eq(projectPlanItems.projectId, input.project.id),
          eq(projectPlanItems.itemType, "phase")
        )
      )
      .get();
    if (!phase) throw new Error("所选项目阶段不存在");
    const row = existing
      ? tx
          .update(projectPlanItems)
          .set({
            parentId: resolvedPhaseId,
            title: input.payload.title,
            description: input.payload.description,
            ownerUserId: input.ownerUserId ?? existing.ownerUserId,
            assignedBy: input.ownerUserId ? input.actorId : existing.assignedBy,
            assignedAt: input.ownerUserId ? new Date() : existing.assignedAt,
            priority: input.payload.priority,
            plannedStartDate: input.payload.plannedStartDate ?? null,
            plannedEndDate: input.payload.dueDate,
            expectedOutcome: input.payload.expectedOutcome ?? null,
            dependencyNote: input.payload.dependencyNote ?? null,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectPlanItems.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(projectPlanItems)
          .values({
            projectId: input.project.id,
            parentId: resolvedPhaseId,
            itemType: "task",
            code: nextCode(tx, projectPlanItems, input.project.id, "TASK"),
            title: input.payload.title,
            description: input.payload.description,
            ownerUserId: input.ownerUserId ?? null,
            assignedBy: input.ownerUserId ? input.actorId : null,
            assignedAt: input.ownerUserId ? new Date() : null,
            priority: input.payload.priority,
            plannedStartDate: input.payload.plannedStartDate ?? null,
            plannedEndDate: input.payload.dueDate,
            expectedOutcome: input.payload.expectedOutcome ?? null,
            dependencyNote: input.payload.dependencyNote ?? null,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    entityType = "project_task";
    entityId = row.id;
    title = `${existing ? "更新" : "创建"}任务：${row.code} ${row.title}`;
  } else if (input.payload.type === "progress_update") {
    const row = tx
      .insert(projectProgressUpdates)
      .values({
        projectId: input.project.id,
        title: input.payload.title,
        completedItems: input.payload.completedItems,
        inProgressItems: input.payload.inProgressItems,
        blockers: input.payload.blockers,
        nextSteps: input.payload.nextSteps,
        occurredAt: input.payload.occurredAt
          ? new Date(input.payload.occurredAt)
          : new Date(),
        sourceDocumentId: input.payload.sourceDocumentId,
        origin: "ai_confirmed",
        createdBy: input.actorId,
      })
      .returning()
      .get();
    entityType = "project_progress";
    entityId = row.id;
    title = `记录项目进展：${row.title}`;
  } else if (input.payload.type === "risk") {
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(projectRisks)
            .where(
              and(
                eq(projectRisks.id, input.payload.targetEntityId),
                eq(projectRisks.projectId, input.project.id)
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的风险不存在，请重新分析或改为新建");
    const row = existing
      ? tx
          .update(projectRisks)
          .set({
            description: input.payload.description,
            impact: input.payload.impact,
            likelihood: input.payload.likelihood,
            mitigation: input.payload.mitigation,
            ownerUserId: input.ownerUserId ?? existing.ownerUserId,
            sourceDocumentId: input.payload.sourceDocumentId,
            version: sql`${projectRisks.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectRisks.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(projectRisks)
          .values({
            projectId: input.project.id,
            code: nextCode(tx, projectRisks, input.project.id, "RISK"),
            description: input.payload.description,
            impact: input.payload.impact,
            likelihood: input.payload.likelihood,
            mitigation: input.payload.mitigation,
            ownerUserId: input.ownerUserId ?? null,
            sourceDocumentId: input.payload.sourceDocumentId,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    entityId = row.id;
    title = `${existing ? "更新" : "确认"}风险：${row.code} ${row.description.slice(0, 80)}`;
  } else if (input.payload.type === "stakeholder") {
    const existing =
      (input.payload.operation ?? "create") !== "create" &&
      input.payload.targetEntityId
        ? tx
            .select()
            .from(projectStakeholders)
            .where(
              and(
                eq(projectStakeholders.id, input.payload.targetEntityId),
                eq(projectStakeholders.projectId, input.project.id)
              )
            )
            .get()
        : undefined;
    if ((input.payload.operation ?? "create") !== "create" && !existing)
      throw new Error("要更新的关键人不存在，请重新分析或改为新建");
    const row = existing
      ? tx
          .update(projectStakeholders)
          .set({
            name: input.payload.name,
            title: input.payload.title,
            projectRole: input.payload.projectRole,
            concerns: input.payload.concerns,
            influence: input.payload.influence,
            attitude: input.payload.attitude,
            sourceDocumentId: input.payload.sourceDocumentId,
            version: sql`${projectStakeholders.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectStakeholders.id, existing.id))
          .returning()
          .get()
      : tx
          .insert(projectStakeholders)
          .values({
            projectId: input.project.id,
            name: input.payload.name,
            title: input.payload.title,
            projectRole: input.payload.projectRole,
            concerns: input.payload.concerns,
            influence: input.payload.influence,
            attitude: input.payload.attitude,
            sourceDocumentId: input.payload.sourceDocumentId,
            createdBy: input.actorId,
          })
          .returning()
          .get();
    entityId = row.id;
    title = `${existing ? "更新" : "确认"}关键人：${row.name}`;
  } else {
    if (!env.featureProjectDelivery)
      throw new Error("项目交付版本功能当前未启用");
    if ((input.payload.operation ?? "create") !== "create")
      throw new Error("AI交付草稿暂不直接覆盖已有版本，请改为新建或手工合并");
    const row = tx
      .insert(deliveryVersions)
      .values({
        projectId: input.project.id,
        versionNo: input.payload.versionNo,
        name: input.payload.name,
        scope: input.payload.scope,
        status: "draft",
        plannedReleaseDate: input.payload.plannedReleaseDate,
        knownIssues: input.payload.knownIssues,
        createdBy: input.actorId,
      })
      .returning()
      .get();
    for (const artifact of input.payload.artifacts)
      tx.insert(deliveryArtifacts)
        .values({
          deliveryVersionId: row.id,
          artifactType: artifact.artifactType,
          name: artifact.name,
          externalUrl: artifact.externalUrl,
          description: artifact.description,
          createdBy: input.actorId,
        })
        .run();
    const requirementIds = [
      ...new Set(
        input.deliveryRequirementIds ?? input.payload.requirementIds ?? []
      ),
    ];
    if (requirementIds.length) {
      const validRequirements = tx
        .select({ id: requirements.id })
        .from(requirements)
        .where(
          and(
            eq(requirements.projectId, input.project.id),
            inArray(requirements.id, requirementIds)
          )
        )
        .all();
      if (validRequirements.length !== requirementIds.length)
        throw new Error("部分交付需求不存在或不属于当前项目");
      for (const requirementId of requirementIds)
        tx.insert(deliveryRequirementLinks)
          .values({
            projectId: input.project.id,
            deliveryVersionId: row.id,
            requirementId,
            createdBy: input.actorId,
          })
          .onConflictDoNothing()
          .run();
    }
    entityType = "delivery_version";
    entityId = row.id;
    title = `创建AI交付草稿：${row.versionNo} ${row.name}`;
  }
  // The shipped evidence_links table only supports requirements and decisions.
  // Other types keep their source, quote and accepted-object relation in the
  // accepted project_ai_candidates row below, in the same transaction.
  if (entityType === "requirement" || entityType === "decision") {
    tx.insert(evidenceLinks)
      .values({
        projectId: input.project.id,
        entityType,
        entityId,
        sourceDocumentId: input.payload.sourceDocumentId,
        createdBy: input.actorId,
      })
      .onConflictDoNothing()
      .run();
  }
  const nextRevision = writeMemoryChange(tx, {
    project: input.project,
    actorId: input.actorId,
    entityType,
    entityId,
    action: `${entityType}.ai_candidate_accepted`,
    eventType: ["requirement", "decision"].includes(entityType)
      ? entityType
      : "project_state",
    title,
    summary: "AI建议已经审核，原文证据请在来源资料中查看。",
    batchKey: input.batchKey,
    uniqueKey: `project-ai-candidate:${input.candidate.id}:accepted`,
    beforeJson: { candidateId: input.candidate.id },
    afterJson: { sourceDocumentId: input.payload.sourceDocumentId },
    auditSource: "ai_accept",
    projectPatch,
  });
  const updated = tx
    .update(projectAiCandidates)
    .set({
      status: "accepted",
      targetMode: input.targetMode ?? "confirm",
      payloadJson: input.payload as unknown as Record<string, unknown>,
      evidenceQuote: input.payload.evidenceQuote,
      evidenceLocatorJson: input.payload.evidenceLocator as Record<
        string,
        unknown
      >,
      acceptedEntityType: entityType,
      acceptedEntityId: entityId,
      operationType: input.payload.operation ?? "create",
      targetEntityType: input.payload.targetEntityType ?? null,
      targetEntityId: input.payload.targetEntityId ?? null,
      candidateKey: input.payload.candidateKey ?? null,
      dependencyKeysJson: input.payload.dependsOnKeys ?? [],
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
  return { entityType, entityId, nextRevision };
}

function enqueueSummaryAfterReview(
  tx: AppTransaction,
  projectId: number,
  memoryRevision: number,
  actorId: number
) {
  tx.insert(backgroundJobs)
    .values({
      jobType: "project_summary_generate",
      businessKey: `project-summary:${projectId}:${memoryRevision}:${PROJECT_SUMMARY_PROMPT_VERSION}`,
      payloadJson: { projectId, memoryRevision },
      createdBy: actorId,
    })
    .onConflictDoNothing()
    .run();
}

export function acceptProjectCandidate(input: AcceptProjectCandidateInput) {
  return database().transaction(tx => {
    const result = acceptProjectCandidateInTransaction(tx, input);
    enqueueSummaryAfterReview(
      tx,
      input.project.id,
      result.nextRevision,
      input.actorId
    );
    return result;
  });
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
  if (!input.items.length) throw new Error("请至少选择一条AI建议");
  return database().transaction(tx => {
    const results = input.items.map((item, index) =>
      acceptProjectCandidateInTransaction(tx, {
        candidate: item.candidate,
        payload: item.payload,
        project: {
          ...input.project,
          version: input.project.version + index,
          memoryRevision: input.project.memoryRevision + index,
        },
        actorId: input.actorId,
        targetMode: input.targetMode,
        phaseId: input.phaseId,
        ownerUserId: input.ownerUserId,
        batchKey: input.batchKey,
      })
    );
    const finalRevision = results.at(-1)!.nextRevision;
    enqueueSummaryAfterReview(
      tx,
      input.project.id,
      finalRevision,
      input.actorId
    );
    return { results, nextRevision: finalRevision };
  });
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
  if (!input.items.length) throw new Error("请至少选择一条AI建议");
  if (input.items.some(item => item.candidate.aiRunId !== input.aiRunId))
    throw new Error("只能提交同一次AI分析产生的建议");
  if (
    input.items.some(item =>
      ["conflict", "possible_duplicate"].includes(
        item.payload.operation ?? "create"
      )
    )
  )
    throw new Error("冲突或可能重复的建议必须逐条处理");

  const priority: Record<ProjectAiCandidate["type"], number> = {
    project_profile: 0,
    requirement: 1,
    decision: 2,
    plan_phase: 3,
    action_item: 4,
    progress_update: 5,
    risk: 6,
    stakeholder: 7,
    delivery_draft: 8,
  };
  const ordered = [...input.items].sort(
    (a, b) => priority[a.payload.type] - priority[b.payload.type]
  );
  const batchKey = `${input.project.id}:${input.actorId}:ai-run-${input.aiRunId}`;

  return database().transaction(tx => {
    validateProjectReviewDependencies(tx, input.project.id, input.items);
    const acceptedByKey = new Map<
      string,
      { entityType: string; entityId: number }
    >();
    const results: Array<{
      candidateId: number;
      candidateType: ProjectAiCandidate["type"];
      entityType: string;
      entityId: number;
    }> = [];
    for (const [index, item] of ordered.entries()) {
      let phaseId = item.phaseId;
      let deliveryRequirementIds: number[] | undefined;
      if (item.payload.type === "action_item") {
        phaseId =
          phaseId ??
          item.payload.phaseId ??
          (item.payload.phaseCandidateKey
            ? acceptedByKey.get(item.payload.phaseCandidateKey)?.entityId
            : undefined);
      }
      if (item.payload.type === "delivery_draft") {
        const requirementIds = new Set(item.payload.requirementIds ?? []);
        for (const key of item.payload.requirementCandidateKeys ?? []) {
          const dependency = acceptedByKey.get(key);
          if (dependency?.entityType === "requirement")
            requirementIds.add(dependency.entityId);
        }
        deliveryRequirementIds = [...requirementIds];
      }
      const accepted = acceptProjectCandidateInTransaction(tx, {
        candidate: item.candidate,
        payload: item.payload,
        project: {
          ...input.project,
          version: input.project.version + index,
          memoryRevision: input.project.memoryRevision + index,
        },
        actorId: input.actorId,
        targetMode: item.targetMode,
        phaseId,
        ownerUserId: item.ownerUserId,
        deliveryRequirementIds,
        batchKey,
      });
      if (item.payload.candidateKey)
        acceptedByKey.set(item.payload.candidateKey, accepted);
      if (item.payload.type === "action_item") {
        const requirementIds = new Set(item.payload.requirementIds ?? []);
        for (const key of item.payload.requirementCandidateKeys ?? []) {
          const dependency = acceptedByKey.get(key);
          if (dependency?.entityType === "requirement")
            requirementIds.add(dependency.entityId);
        }
        for (const requirementId of requirementIds)
          tx.insert(projectTaskRequirementLinks)
            .values({
              projectId: input.project.id,
              taskId: accepted.entityId,
              requirementId,
              createdBy: input.actorId,
            })
            .onConflictDoNothing()
            .run();
      }
      results.push({
        candidateId: item.candidate.id,
        candidateType: item.payload.type,
        entityType: accepted.entityType,
        entityId: accepted.entityId,
      });
    }
    const finalRevision = input.project.memoryRevision + results.length;
    enqueueSummaryAfterReview(
      tx,
      input.project.id,
      finalRevision,
      input.actorId
    );
    return { results, nextRevision: finalRevision };
  });
}

// Preview and commit share these checks; commit repeats them inside its transaction.
export function validateProjectReviewDependencies(
  tx: AppTransaction,
  projectId: number,
  items: Array<{ payload: ProjectAiCandidate; phaseId?: number }>
) {
  const byKey = new Map<string, ProjectAiCandidate>();
  for (const { payload } of items) {
    if (!payload.candidateKey) continue;
    if (byKey.has(payload.candidateKey))
      throw new Error("建议的依赖标识重复，请重新分析");
    byKey.set(payload.candidateKey, payload);
  }
  const requireDependency = (
    key: string,
    type?: ProjectAiCandidate["type"]
  ) => {
    const dependency = byKey.get(key);
    if (!dependency || (type && dependency.type !== type))
      throw new Error(
        `缺少所需的依赖建议：${key}，请一并勾选或改为关联现有内容`
      );
  };
  for (const { payload, phaseId } of items) {
    for (const key of payload.dependsOnKeys ?? []) requireDependency(key);
    if (payload.type === "action_item") {
      let resolvedPhaseId = phaseId ?? payload.phaseId;
      if (!resolvedPhaseId && payload.phaseCandidateKey) {
        requireDependency(payload.phaseCandidateKey, "plan_phase");
      } else {
        if (
          !resolvedPhaseId &&
          payload.targetEntityId &&
          payload.operation !== "create"
        ) {
          resolvedPhaseId = tx
            .select({ parentId: projectPlanItems.parentId })
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.id, payload.targetEntityId),
                eq(projectPlanItems.projectId, projectId),
                eq(projectPlanItems.itemType, "task")
              )
            )
            .get()?.parentId;
        }
        const phase =
          resolvedPhaseId &&
          tx
            .select({ id: projectPlanItems.id })
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.id, resolvedPhaseId),
                eq(projectPlanItems.projectId, projectId),
                eq(projectPlanItems.itemType, "phase")
              )
            )
            .get();
        if (!phase)
          throw new Error("任务必须关联当前项目的有效阶段，或同时勾选阶段建议");
      }
    }
    if (payload.type === "action_item" || payload.type === "delivery_draft") {
      for (const key of payload.requirementCandidateKeys ?? [])
        requireDependency(key, "requirement");
      const ids = [...new Set(payload.requirementIds ?? [])];
      if (ids.length) {
        const valid = tx
          .select({ id: requirements.id })
          .from(requirements)
          .where(
            and(
              eq(requirements.projectId, projectId),
              inArray(requirements.id, ids)
            )
          )
          .all();
        if (valid.length !== ids.length)
          throw new Error("部分关联需求不存在或不属于当前项目");
      }
    }
    if (payload.type === "delivery_draft") {
      if (!env.featureProjectDelivery)
        throw new Error("项目交付版本功能当前未启用");
      if ((payload.operation ?? "create") !== "create")
        throw new Error("AI交付草稿暂不直接覆盖已有版本，请改为新建或手工合并");
    }
  }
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
