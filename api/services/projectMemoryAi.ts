import { createHash } from "node:crypto";
import path from "node:path";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import {
  backgroundJobs,
  decisionOptions,
  decisions,
  evidenceLinks,
  projectAiCandidates,
  projectAiRuns,
  projectPlanItems,
  projectRisks,
  projectStakeholders,
  projectSummaries,
  projects,
  requirements,
  sourceDocumentExtractions,
  sourceDocuments,
} from "@db/schema";
import {
  ProjectAiOutputSchema,
  ProjectSummarySchema,
  type ProjectAiCandidate,
} from "@contracts/projectMemoryAi";
import { chatJson, LLM_CONFIG } from "../lib/llm";
import type { AppTransaction } from "../queries/connection";
import { projectFileRoot } from "../routes/projectFiles";
import { database, writeMemoryChange } from "./projectMemoryAccess";
import { PARSER_VERSION } from "./documentParserConstants";
import { parseInChildProcess } from "./documentParserProcess";
import { rebuildProjectMemorySearch } from "./projectMemorySearch";

export const PROJECT_AI_PROMPT_VERSION = "project-memory-candidates-v1";
export const PROJECT_SUMMARY_PROMPT_VERSION = "project-memory-summary-v1";
export { PARSER_VERSION };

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
  const material = {
    ...candidate,
    evidenceQuote: normalize(candidate.evidenceQuote),
  };
  return hash(`${projectId}|${candidate.type}|${canonical(material)}`);
}

export function quoteExists(text: string, quote: string) {
  return normalize(text).includes(normalize(quote));
}

function findCandidateDuplicate(
  tx: AppTransaction,
  projectId: number,
  candidate: ProjectAiCandidate
): { type: string; id: number } | null {
  if (candidate.type === "requirement") {
    const row = tx
      .select({ id: requirements.id })
      .from(requirements)
      .where(
        and(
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
          eq(projectPlanItems.projectId, projectId),
          eq(projectPlanItems.itemType, "task"),
          eq(projectPlanItems.title, candidate.title)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "project_task", id: row.id } : null;
  }
  if (candidate.type === "risk") {
    const row = tx
      .select({ id: projectRisks.id })
      .from(projectRisks)
      .where(
        and(
          eq(projectRisks.projectId, projectId),
          eq(projectRisks.description, candidate.description)
        )
      )
      .limit(1)
      .get();
    return row ? { type: "risk", id: row.id } : null;
  }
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
  if (extraction.parserType === "spreadsheet") {
    const line = text
      .split("\n")
      .findIndex(value => normalize(value).includes(normalize(quote)));
    if (line >= 0 && items[line]) return items[line];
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
    await database()
      .update(sourceDocumentExtractions)
      .set({
        status: "failed",
        errorCode: String(error instanceof Error ? error.message : error).slice(
          0,
          100
        ),
        errorMessage: String(
          error instanceof Error ? error.message : error
        ).slice(0, 1000),
        updatedAt: new Date(),
      })
      .where(eq(sourceDocumentExtractions.id, extractionId));
    throw error;
  }
}

export async function handleCandidateExtractJob(
  payload: Record<string, unknown>,
  progress: (value: number, step: string) => Promise<boolean>
) {
  const aiRunId = Number(payload.aiRunId);
  const runRows = await database()
    .select()
    .from(projectAiRuns)
    .where(eq(projectAiRuns.id, aiRunId))
    .limit(1);
  const run = runRows[0];
  if (!run) throw new Error("AI分析批次不存在");
  await database()
    .update(projectAiRuns)
    .set({ status: "running", startedAt: new Date(), updatedAt: new Date() })
    .where(eq(projectAiRuns.id, aiRunId));
  try {
    const sourceIds = run.sourceScopeJson;
    const rows = await database()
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
          eq(sourceDocuments.projectId, run.projectId),
          inArray(sourceDocuments.id, sourceIds)
        )
      )
      .orderBy(desc(sourceDocumentExtractions.version));
    const latest = new Map<number, (typeof rows)[number]>();
    for (const row of rows)
      if (!latest.has(row.source.id)) latest.set(row.source.id, row);
    if (latest.size !== sourceIds.length)
      throw new Error("部分资料尚未完成解析或低置信度结果尚未确认");
    await progress(20, "整理证据文本");
    const evidencePack = [...latest.values()]
      .map(
        ({ source, extraction }) =>
          `\n=== SOURCE ${source.id}: ${source.title} ===\n${(extraction.contentText ?? "").slice(0, 100_000)}`
      )
      .join("\n")
      .slice(0, 240_000);
    const output = await chatJson(
      [
        {
          role: "system",
          content: `你是项目资料提取助手。只依据给定资料提取候选。每条必须逐字引用资料中真实存在的 evidenceQuote，并使用标题中 SOURCE 后的数字作为 sourceDocumentId。讨论中的设想不能当作已确认决策；没有证据就不要输出。

只输出以下严格JSON结构：
{"candidates":[
  {"type":"requirement","version":1,"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","customerStatement":null,"businessValue":null,"priority":"high|medium|low"},
  {"type":"decision","version":1,"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","problem":null,"finalChoice":null,"rationale":null,"options":[{"title":"...","pros":null,"cons":null,"rejectionReason":null}]},
  {"type":"action_item","version":1,"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"title":"...","description":null,"suggestedOwnerName":null,"dueDate":null,"priority":"high|medium|low"},
  {"type":"risk","version":1,"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"description":"...","impact":null,"likelihood":"high|medium|low","mitigation":null},
  {"type":"stakeholder","version":1,"sourceDocumentId":1,"evidenceQuote":"逐字原文","evidenceLocator":{"kind":"text","start":0,"end":10},"name":"...","title":null,"projectRole":null,"concerns":null,"influence":"high|medium|low","attitude":"supportive|neutral|opposed|unknown"}
]}
evidenceLocator会由系统依据原文重新计算，你仍需输出合法结构。日期必须是YYYY-MM-DD或null。`,
        },
        { role: "user", content: evidencePack },
      ],
      ProjectAiOutputSchema,
      { temperature: 0.1, maxTokens: 12000, maxAttempts: 2 }
    );
    await progress(75, "校验证据位置");
    const accepted = output.candidates.flatMap(candidate => {
      const source = latest.get(candidate.sourceDocumentId);
      const locator = source
        ? resolveEvidenceLocator(source.extraction, candidate.evidenceQuote)
        : null;
      return locator
        ? [{ ...candidate, evidenceLocator: locator } as ProjectAiCandidate]
        : [];
    });
    database().transaction(tx => {
      for (const candidate of accepted) {
        const duplicate = findCandidateDuplicate(tx, run.projectId, candidate);
        tx.insert(projectAiCandidates)
          .values({
            projectId: run.projectId,
            aiRunId: run.id,
            candidateType: candidate.type,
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
            dedupeKey: candidateDedupeKey(run.projectId, candidate),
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
    return {
      aiRunId,
      received: output.candidates.length,
      accepted: accepted.length,
      discardedWithoutEvidence: output.candidates.length - accepted.length,
    };
  } catch (error) {
    await database()
      .update(projectAiRuns)
      .set({
        status: "failed",
        errorMessage: String(
          error instanceof Error ? error.message : error
        ).slice(0, 2000),
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projectAiRuns.id, run.id));
    throw error;
  }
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
};

function acceptProjectCandidateInTransaction(
  tx: AppTransaction,
  input: AcceptProjectCandidateInput
) {
  let entityType: string = input.payload.type;
  let entityId = 0;
  let title = "";
  if (input.payload.type === "requirement") {
    const confirmed = input.targetMode === "confirm";
    const row = tx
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
    entityId = row.id;
    title = `${confirmed ? "确认" : "保存"}需求：${row.code} ${row.title}`;
  } else if (input.payload.type === "decision") {
    const confirmed = input.targetMode === "confirm";
    const row = tx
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
    title = `${confirmed ? "确认" : "保存"}决策：${row.code} ${row.title}`;
  } else if (input.payload.type === "action_item") {
    if (!input.phaseId) throw new Error("行动项确认时必须选择项目阶段");
    const phase = tx
      .select()
      .from(projectPlanItems)
      .where(
        and(
          eq(projectPlanItems.id, input.phaseId),
          eq(projectPlanItems.projectId, input.project.id),
          eq(projectPlanItems.itemType, "phase")
        )
      )
      .get();
    if (!phase) throw new Error("所选项目阶段不存在");
    const row = tx
      .insert(projectPlanItems)
      .values({
        projectId: input.project.id,
        parentId: input.phaseId,
        itemType: "task",
        code: nextCode(tx, projectPlanItems, input.project.id, "TASK"),
        title: input.payload.title,
        description: input.payload.description,
        ownerUserId: input.ownerUserId ?? null,
        assignedBy: input.ownerUserId ? input.actorId : null,
        assignedAt: input.ownerUserId ? new Date() : null,
        priority: input.payload.priority,
        plannedEndDate: input.payload.dueDate,
        createdBy: input.actorId,
      })
      .returning()
      .get();
    entityType = "project_task";
    entityId = row.id;
    title = `创建任务：${row.code} ${row.title}`;
  } else if (input.payload.type === "risk") {
    const row = tx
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
    title = `确认风险：${row.code} ${row.description.slice(0, 80)}`;
  } else {
    const row = tx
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
    title = `确认关键人：${row.name}`;
  }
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
  const nextRevision = writeMemoryChange(tx, {
    project: input.project,
    actorId: input.actorId,
    entityType,
    entityId,
    action: `${entityType}.ai_candidate_accepted`,
    eventType: entityType === "project_task" ? "project_state" : entityType,
    title,
    summary: input.payload.evidenceQuote,
    uniqueKey: `project-ai-candidate:${input.candidate.id}:accepted`,
    beforeJson: { candidateId: input.candidate.id },
    afterJson: { sourceDocumentId: input.payload.sourceDocumentId },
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

export function attachProjectCandidateEvidence(input: {
  candidate: typeof projectAiCandidates.$inferSelect;
  project: typeof projects.$inferSelect;
  actorId: number;
  payload: ProjectAiCandidate;
  entityType: string;
  entityId: number;
}) {
  return database().transaction(tx => {
    const exists =
      input.entityType === "requirement"
        ? tx
            .select({ id: requirements.id })
            .from(requirements)
            .where(
              and(
                eq(requirements.id, input.entityId),
                eq(requirements.projectId, input.project.id)
              )
            )
            .get()
        : input.entityType === "decision"
          ? tx
              .select({ id: decisions.id })
              .from(decisions)
              .where(
                and(
                  eq(decisions.id, input.entityId),
                  eq(decisions.projectId, input.project.id)
                )
              )
              .get()
          : input.entityType === "project_task"
            ? tx
                .select({ id: projectPlanItems.id })
                .from(projectPlanItems)
                .where(
                  and(
                    eq(projectPlanItems.id, input.entityId),
                    eq(projectPlanItems.projectId, input.project.id),
                    eq(projectPlanItems.itemType, "task")
                  )
                )
                .get()
            : input.entityType === "risk"
              ? tx
                  .select({ id: projectRisks.id })
                  .from(projectRisks)
                  .where(
                    and(
                      eq(projectRisks.id, input.entityId),
                      eq(projectRisks.projectId, input.project.id)
                    )
                  )
                  .get()
              : tx
                  .select({ id: projectStakeholders.id })
                  .from(projectStakeholders)
                  .where(
                    and(
                      eq(projectStakeholders.id, input.entityId),
                      eq(projectStakeholders.projectId, input.project.id)
                    )
                  )
                  .get();
    if (!exists) throw new Error("要关联的正式对象不存在或不属于该项目");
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
      summary: input.payload.evidenceQuote,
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
  const [project] = await database()
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("项目不存在");
  await database()
    .insert(projectSummaries)
    .values({
      projectId,
      memoryRevision,
      status: "pending",
      model: LLM_CONFIG.model,
      promptVersion: PROJECT_SUMMARY_PROMPT_VERSION,
    })
    .onConflictDoNothing();
  try {
    await progress(20, "读取已确认项目事实");
    const [reqs, decs, tasks, risks, stakeholders] = await Promise.all([
      database()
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
        ),
      database()
        .select()
        .from(decisions)
        .where(
          and(
            eq(decisions.projectId, projectId),
            eq(decisions.status, "confirmed")
          )
        ),
      database()
        .select()
        .from(projectPlanItems)
        .where(
          and(
            eq(projectPlanItems.projectId, projectId),
            eq(projectPlanItems.itemType, "task")
          )
        ),
      database()
        .select()
        .from(projectRisks)
        .where(
          and(
            eq(projectRisks.projectId, projectId),
            inArray(projectRisks.status, ["open", "mitigating"])
          )
        ),
      database()
        .select()
        .from(projectStakeholders)
        .where(
          and(
            eq(projectStakeholders.projectId, projectId),
            sql`${projectStakeholders.archivedAt} IS NULL`
          )
        ),
    ]);
    const facts = {
      objective: project.objective ?? "",
      requirements: reqs,
      decisions: decs,
      tasks,
      risks,
      stakeholders,
    };
    const summary = await chatJson(
      [
        {
          role: "system",
          content:
            "只根据给定的人工确认项目事实生成结构化项目摘要。不得补充不存在的信息。",
        },
        { role: "user", content: JSON.stringify(facts) },
      ],
      ProjectSummarySchema,
      { temperature: 0.1, maxTokens: 4000 }
    );
    await progress(85, "保存摘要版本");
    database().transaction(tx => {
      tx.update(projectSummaries)
        .set({
          status: "done",
          summaryJson: summary,
          evidenceJson: [
            ...reqs.map(v => ({ type: "requirement", id: v.id })),
            ...decs.map(v => ({ type: "decision", id: v.id })),
            ...tasks.map(v => ({ type: "project_task", id: v.id })),
            ...risks.map(v => ({ type: "risk", id: v.id })),
            ...stakeholders.map(v => ({ type: "stakeholder", id: v.id })),
          ],
          errorMessage: null,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(projectSummaries.projectId, projectId),
            eq(projectSummaries.memoryRevision, memoryRevision)
          )
        )
        .run();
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
          eq(projectSummaries.memoryRevision, memoryRevision)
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
  project_summary_generate: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleSummaryJob(job.payloadJson, progress),
  project_search_index: (
    job: { payloadJson: Record<string, unknown> },
    progress: (value: number, step: string) => Promise<boolean>
  ) => handleSearchIndexJob(job.payloadJson, progress),
};
