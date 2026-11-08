import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { missingSuggestionDependencies } from "@contracts/projectAiDependencies";
import { and, desc, eq, inArray, like, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  backgroundJobs,
  decisions,
  deliveryVersions,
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
  users,
} from "@db/schema";
import { ProjectAiCandidateSchema } from "@contracts/projectMemoryAi";
import { INVALID_PDF_CODE, INVALID_PDF_MESSAGE, isInvalidPdfStructure, displayParseError } from "@contracts/documentParsing";
import { protectedQuery } from "../middleware";
import { env } from "../lib/env";
import { LLM_CONFIG } from "../lib/llm";
import {
  enqueueBackgroundJob,
  retryFailedJob,
} from "../services/backgroundJobs";
import {
  assertProjectDocumentParseEnabled,
  assertProjectAiOrganizerEnabled,
  assertProjectMemoryAiEnabled,
  assertProjectMemorySearchEnabled,
} from "../services/featureFlags";
import {
  candidateDedupeKey,
  candidateReviewPayload,
  acceptProjectCandidate,
  acceptProjectCandidatesBatch,
  commitProjectReviewBatch,
  validateProjectReviewDependencies,
  attachProjectCandidateEvidence,
  quoteExists,
  PARSER_VERSION,
  PROJECT_AI_PROMPT_VERSION,
  PROJECT_SUMMARY_PROMPT_VERSION,
} from "../services/projectMemoryAi";
import {
  database,
  projectActor,
  requireProjectAccess,
} from "../services/projectMemoryAccess";
import { searchProjectMemory } from "../services/projectMemorySearch";
import { listProjectMembers } from "../repositories/projectRepository";

function assertAiAudience(user: { role: string }) {
  if (env.projectMemoryAiAudience === "admin" && user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "AI项目记忆当前仅向管理员试点开放",
    });
  }
}

const candidateTypes = [
  "project_profile",
  "requirement",
  "decision",
  "action_item",
  "plan_phase",
  "progress_update",
  "risk",
  "stakeholder",
  "delivery_draft",
] as const;

const aiReviewItemSchema = z.object({
  candidateId: z.number().int().positive(),
  expectedVersion: z.number().int().nonnegative(),
  editedPayload: z.unknown().optional(),
  targetMode: z.enum(["draft", "confirm"]).optional(),
  phaseId: z.number().int().positive().optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
});

const aiReviewBatchSchema = z.object({
  projectId: z.number().int().positive(),
  aiRunId: z.number().int().positive(),
  expectedMemoryRevision: z.number().int().nonnegative(),
  items: z.array(aiReviewItemSchema).min(1).max(100),
});

async function sourceAndAccess(
  user: { id: number; role: string },
  sourceDocumentId: number,
  mode: "read" | "edit" | "manage"
) {
  const rows = await database()
    .select()
    .from(sourceDocuments)
    .where(eq(sourceDocuments.id, sourceDocumentId))
    .limit(1);
  if (!rows[0] || rows[0].archivedAt)
    throw new TRPCError({ code: "NOT_FOUND", message: "项目资料不存在" });
  const access = await requireProjectAccess(
    projectActor(user),
    rows[0].projectId,
    mode
  );
  return { source: rows[0], access };
}

async function prepareAiReviewBatch(
  user: { id: number; role: string },
  input: z.infer<typeof aiReviewBatchSchema>
) {
  if (
    new Set(input.items.map(item => item.candidateId)).size !==
    input.items.length
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "选择项中存在重复候选",
    });
  const access = await requireProjectAccess(
    projectActor(user),
    input.projectId,
    "manage"
  );
  if (access.project.memoryRevision !== input.expectedMemoryRevision)
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目在分析后已发生变化，请重新分析或逐条合并",
    });
  const run = await database()
    .select()
    .from(projectAiRuns)
    .where(
      and(
        eq(projectAiRuns.id, input.aiRunId),
        eq(projectAiRuns.projectId, input.projectId)
      )
    )
    .limit(1)
    .then(rows => rows[0]);
  if (!run || run.status !== "done")
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "AI分析尚未完成",
    });
  if (run.baseMemoryRevision !== input.expectedMemoryRevision)
    throw new TRPCError({
      code: "CONFLICT",
      message: "该批建议基于旧版本项目生成，请重新分析",
    });
  const members = await listProjectMembers(input.projectId);
  const memberIds = new Set(members.map(member => member.userId));
  const rows = await database()
    .select()
    .from(projectAiCandidates)
    .where(
      and(
        eq(projectAiCandidates.projectId, input.projectId),
        eq(projectAiCandidates.aiRunId, input.aiRunId),
        inArray(
          projectAiCandidates.id,
          input.items.map(item => item.candidateId)
        )
      )
    );
  const byId = new Map(rows.map(row => [row.id, row]));
  const parsedItems: Array<{
    candidate: typeof projectAiCandidates.$inferSelect;
    payload: z.infer<typeof ProjectAiCandidateSchema>;
    targetMode?: "draft" | "confirm";
    phaseId?: number;
    ownerUserId?: number | null;
  }> = [];
  const counts = Object.fromEntries(
    candidateTypes.map(type => [type, 0])
  ) as Record<(typeof candidateTypes)[number], number>;
  for (const requested of input.items) {
    const candidate = byId.get(requested.candidateId);
    if (!candidate)
      throw new TRPCError({ code: "NOT_FOUND", message: "部分候选不存在" });
    if (
      candidate.status !== "pending" ||
      candidate.version !== requested.expectedVersion
    )
      throw new TRPCError({
        code: "CONFLICT",
        message: "部分候选已被其他人处理",
      });
    if (
      candidate.duplicateOfId ||
      ["conflict", "possible_duplicate"].includes(candidate.operationType)
    )
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "冲突或可能重复的建议必须逐条处理",
      });
    if (requested.ownerUserId && !memberIds.has(requested.ownerUserId))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "负责人必须是当前项目成员",
      });
    const parsed = ProjectAiCandidateSchema.safeParse({
      ...candidate.payloadJson,
      ...(requested.editedPayload && typeof requested.editedPayload === "object"
        ? requested.editedPayload
        : {}),
      sourceDocumentId: candidate.sourceDocumentId,
      evidenceQuote: candidate.evidenceQuote,
      evidenceLocator: candidate.evidenceLocatorJson,
    });
    if (!parsed.success || parsed.data.type !== candidate.candidateType)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "部分建议内容不符合数据规则",
      });
    const evidence = await database()
      .select({ content: sourceDocumentExtractions.contentText })
      .from(sourceDocumentExtractions)
      .where(
        and(
          eq(
            sourceDocumentExtractions.sourceDocumentId,
            candidate.sourceDocumentId
          ),
          inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
        )
      )
      .orderBy(desc(sourceDocumentExtractions.version))
      .limit(1)
      .then(values => values[0]);
    if (
      !evidence?.content ||
      !quoteExists(evidence.content, candidate.evidenceQuote)
    )
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "部分建议已无法定位原文证据",
      });
    counts[candidate.candidateType as (typeof candidateTypes)[number]] += 1;
    parsedItems.push({
      candidate,
      payload: parsed.data,
      targetMode: requested.targetMode,
      phaseId: requested.phaseId,
      ownerUserId: requested.ownerUserId,
    });
  }
  try {
    database().transaction(tx =>
      validateProjectReviewDependencies(tx, input.projectId, parsedItems)
    );
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "建议依赖检查失败",
    });
  }
  return { access, run, parsedItems, counts };
}

export const projectMemoryAiProcedures = {
  requestParse: protectedQuery
    .input(z.object({ sourceDocumentId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectDocumentParseEnabled();
      assertAiAudience(ctx.user);
      const { source } = await sourceAndAccess(
        ctx.user,
        input.sourceDocumentId,
        "edit"
      );
      if (source.externalUrl && !source.contentText && !source.storageKey)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "外部链接不会自动抓取，请粘贴正文或上传文件",
        });
      const latest = await database()
        .select()
        .from(sourceDocumentExtractions)
        .where(eq(sourceDocumentExtractions.sourceDocumentId, source.id))
        .orderBy(desc(sourceDocumentExtractions.version))
        .limit(1);
      if (latest[0]?.status === "failed" && latest[0].parserVersion === PARSER_VERSION &&
          latest[0].fileSha256 === (source.fileSha256 ?? null) &&
          (isInvalidPdfStructure(latest[0].errorCode) || isInvalidPdfStructure(latest[0].errorMessage)))
        throw new TRPCError({ code: "BAD_REQUEST", message: INVALID_PDF_MESSAGE });
      if (
        latest[0] &&
        latest[0].parserVersion === PARSER_VERSION &&
        latest[0].fileSha256 === (source.fileSha256 ?? null) &&
        ["pending", "ready", "confirmed", "needs_review"].includes(
          latest[0].status
        )
      )
        return latest[0];
      const created = await database()
        .insert(sourceDocumentExtractions)
        .values({
          sourceDocumentId: source.id,
          version: (latest[0]?.version ?? 0) + 1,
          status: "pending",
          parserType: "detecting",
          parserVersion: PARSER_VERSION,
          fileSha256: source.fileSha256 ?? null,
        })
        .returning();
      await enqueueBackgroundJob({
        jobType: "document_parse",
        businessKey: `document-parse:${source.id}:${source.fileSha256 ?? "text"}:${PARSER_VERSION}:v${created[0].version}`,
        payload: { extractionId: created[0].id },
        createdBy: ctx.user.id,
        maxAttempts: 3,
      });
      return created[0];
    }),

  parseStatus: protectedQuery
    .input(z.object({ sourceDocumentId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const { access } = await sourceAndAccess(
        ctx.user,
        input.sourceDocumentId,
        "read"
      );
      if (!access.canReadRaw)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "只有项目成员和管理员可以查看解析正文",
        });
      const rows = await database()
        .select()
        .from(sourceDocumentExtractions)
        .where(
          eq(sourceDocumentExtractions.sourceDocumentId, input.sourceDocumentId)
        )
        .orderBy(desc(sourceDocumentExtractions.version))
        .limit(1);
      const extraction = rows[0];
      return extraction && (isInvalidPdfStructure(extraction.errorCode) || isInvalidPdfStructure(extraction.errorMessage))
        ? { ...extraction, errorCode: INVALID_PDF_CODE, errorMessage: INVALID_PDF_MESSAGE }
        : extraction ? { ...extraction, errorMessage: displayParseError(extraction.errorMessage),
          errorCode: extraction.errorCode?.startsWith("Cannot access file ") ? "LEGACY_FILE_READ_FAILED" : extraction.errorCode } : null;
    }),

  confirmParse: protectedQuery
    .input(z.object({ extractionId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectDocumentParseEnabled();
      assertAiAudience(ctx.user);
      const rows = await database()
        .select({
          extraction: sourceDocumentExtractions,
          source: sourceDocuments,
        })
        .from(sourceDocumentExtractions)
        .innerJoin(
          sourceDocuments,
          eq(sourceDocuments.id, sourceDocumentExtractions.sourceDocumentId)
        )
        .where(eq(sourceDocumentExtractions.id, input.extractionId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "解析结果不存在" });
      await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].source.projectId,
        "edit"
      );
      const result = await database()
        .update(sourceDocumentExtractions)
        .set({
          status: "confirmed",
          reviewedBy: ctx.user.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(sourceDocumentExtractions.id, input.extractionId),
            eq(sourceDocumentExtractions.status, "needs_review")
          )
        );
      if (result.changes !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "该解析结果无需确认或状态已变化",
        });
      const waitingRuns = await database()
        .select()
        .from(projectAiRuns)
        .where(
          and(
            eq(projectAiRuns.projectId, rows[0].source.projectId),
            eq(projectAiRuns.status, "waiting_review")
          )
        );
      for (const run of waitingRuns) {
        if (!run.sourceScopeJson.includes(rows[0].source.id)) continue;
        await database()
          .update(projectAiRuns)
          .set({ status: "parsing", updatedAt: new Date() })
          .where(eq(projectAiRuns.id, run.id));
        const job = await enqueueBackgroundJob({
          jobType: "project_organize",
          businessKey: `project-organize:${run.id}:${PROJECT_AI_PROMPT_VERSION}:resume:${input.extractionId}`,
          payload: { aiRunId: run.id },
          createdBy: ctx.user.id,
          maxAttempts: 3,
        });
        if (job.status === "failed") await retryFailedJob(job.id);
      }
      return { ok: true };
    }),

  requestProjectOrganize: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        sourceDocumentIds: z.array(z.number().int().positive()).min(1).max(20),
        expectedMemoryRevision: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDocumentParseEnabled();
      assertProjectMemoryAiEnabled();
      assertProjectAiOrganizerEnabled();
      assertAiAudience(ctx.user);
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      if (access.project.memoryRevision !== input.expectedMemoryRevision)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目内容已更新，请刷新后重新发起整理",
        });
      const sourceIds = [...new Set(input.sourceDocumentIds)].sort(
        (a, b) => a - b
      );
      const sources = await database()
        .select()
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.projectId, input.projectId),
            inArray(sourceDocuments.id, sourceIds),
            sql`${sourceDocuments.archivedAt} IS NULL`
          )
        );
      if (sources.length !== sourceIds.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "部分资料不存在或不属于当前项目",
        });
      const unsupported = sources.find(
        source =>
          source.externalUrl && !source.contentText && !source.storageKey
      );
      if (unsupported)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `资料《${unsupported.title}》是外部链接，请先粘贴正文或上传文件`,
        });
      const inputHash = createHash("sha256")
        .update(
          `${input.expectedMemoryRevision}|${sources
            .sort((a, b) => a.id - b.id)
            .map(
              source =>
                `${source.id}:${source.version}:${source.fileSha256 ?? "text"}`
            )
            .join("|")}`
        )
        .digest("hex");
      const inserted = await database()
        .insert(projectAiRuns)
        .values({
          projectId: input.projectId,
          status: "parsing",
          sourceScopeJson: sourceIds,
          model: LLM_CONFIG.model,
          promptVersion: PROJECT_AI_PROMPT_VERSION,
          inputHash,
          baseMemoryRevision: input.expectedMemoryRevision,
          createdBy: ctx.user.id,
        })
        .onConflictDoNothing()
        .run();
      const run = await database()
        .select()
        .from(projectAiRuns)
        .where(
          and(
            eq(projectAiRuns.projectId, input.projectId),
            eq(projectAiRuns.inputHash, inputHash),
            eq(projectAiRuns.promptVersion, PROJECT_AI_PROMPT_VERSION)
          )
        )
        .limit(1)
        .then(rows => rows[0]);
      if (!run)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "无法创建AI整理批次",
        });
      if (
        inserted.changes === 0 &&
        ["done", "pending", "running", "parsing", "waiting_review"].includes(
          run.status
        )
      )
        return run;
      if (run.status === "failed")
        await database()
          .update(projectAiRuns)
          .set({
            status: "parsing",
            errorMessage: null,
            completedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(projectAiRuns.id, run.id));
      const job = await enqueueBackgroundJob({
        jobType: "project_organize",
        businessKey: `project-organize:${run.id}:${PROJECT_AI_PROMPT_VERSION}`,
        payload: { aiRunId: run.id },
        createdBy: ctx.user.id,
        maxAttempts: 3,
      });
      if (job.status === "failed") await retryFailedJob(job.id);
      return { ...run, status: "parsing" as const };
    }),

  requestAiAnalysis: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        sourceDocumentIds: z.array(z.number().int().positive()).min(1).max(20),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      const sourceIds = [...new Set(input.sourceDocumentIds)].sort(
        (a, b) => a - b
      );
      const rows = await database()
        .select({
          sourceId: sourceDocuments.id,
          status: sourceDocumentExtractions.status,
          version: sourceDocumentExtractions.version,
          content: sourceDocumentExtractions.contentText,
        })
        .from(sourceDocuments)
        .innerJoin(
          sourceDocumentExtractions,
          eq(sourceDocumentExtractions.sourceDocumentId, sourceDocuments.id)
        )
        .where(
          and(
            eq(sourceDocuments.projectId, input.projectId),
            inArray(sourceDocuments.id, sourceIds),
            inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
          )
        )
        .orderBy(desc(sourceDocumentExtractions.version));
      const latest = new Map<number, (typeof rows)[number]>();
      for (const row of rows)
        if (!latest.has(row.sourceId)) latest.set(row.sourceId, row);
      if (latest.size !== sourceIds.length)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "请先完成全部资料解析，并确认低置信度OCR结果",
        });
      const inputHash = createHash("sha256")
        .update(
          sourceIds
            .map(
              id =>
                `${id}:${latest.get(id)!.version}:${createHash("sha256")
                  .update(latest.get(id)!.content ?? "")
                  .digest("hex")}`
            )
            .join("|")
        )
        .digest("hex");
      await database()
        .insert(projectAiRuns)
        .values({
          projectId: input.projectId,
          sourceScopeJson: sourceIds,
          model: LLM_CONFIG.model,
          promptVersion: PROJECT_AI_PROMPT_VERSION,
          inputHash,
          baseMemoryRevision: access.project.memoryRevision,
          createdBy: ctx.user.id,
        })
        .onConflictDoNothing();
      const runs = await database()
        .select()
        .from(projectAiRuns)
        .where(
          and(
            eq(projectAiRuns.projectId, input.projectId),
            eq(projectAiRuns.inputHash, inputHash),
            eq(projectAiRuns.promptVersion, PROJECT_AI_PROMPT_VERSION)
          )
        )
        .limit(1);
      const run = runs[0];
      if (run.status === "failed")
        await database()
          .update(projectAiRuns)
          .set({
            status: "pending",
            errorMessage: null,
            completedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(projectAiRuns.id, run.id));
      const job = await enqueueBackgroundJob({
        jobType: "project_candidate_extract",
        businessKey: `project-candidates:${run.id}:${PROJECT_AI_PROMPT_VERSION}`,
        payload: { aiRunId: run.id },
        createdBy: ctx.user.id,
        maxAttempts: 3,
      });
      if (job.status === "failed") await retryFailedJob(job.id);
      return {
        ...run,
        status: run.status === "failed" ? "pending" : run.status,
      };
    }),

  aiRunStatus: protectedQuery
    .input(z.object({ aiRunId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const run = await database()
        .select()
        .from(projectAiRuns)
        .where(eq(projectAiRuns.id, input.aiRunId))
        .limit(1)
        .then(rows => rows[0]);
      if (!run)
        throw new TRPCError({ code: "NOT_FOUND", message: "AI分析任务不存在" });
      await requireProjectAccess(projectActor(ctx.user), run.projectId, "edit");
      const jobs = await database()
        .select()
        .from(backgroundJobs)
        .where(
          or(
            like(
              backgroundJobs.businessKey,
              `project-organize:${run.id}:${PROJECT_AI_PROMPT_VERSION}%`
            ),
            eq(
              backgroundJobs.businessKey,
              `project-candidates:${run.id}:${PROJECT_AI_PROMPT_VERSION}`
            )
          )
        )
        .orderBy(desc(backgroundJobs.id));
      const job = jobs[0];
      const pendingCount = run.status === "done"
        ? await database().$count(projectAiCandidates, and(
            eq(projectAiCandidates.aiRunId, run.id),
            eq(projectAiCandidates.status, "pending")
          ))
        : null;
      return {
        pendingCount,
        run: { ...run, errorMessage: displayParseError(run.errorMessage) },
        jobStatus: job?.status ?? null,
        progress: job?.progress ?? (run.status === "done" ? 100 : 0),
        step: job?.step ?? run.status,
        stale:
          run.baseMemoryRevision !==
          (
            await requireProjectAccess(
              projectActor(ctx.user),
              run.projectId,
              "edit"
            )
          ).project.memoryRevision,
      };
    }),

  aiInbox: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        type: z.enum(candidateTypes).optional(),
        status: z.enum(["pending", "accepted", "rejected"]).default("pending"),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      const filters = [
        eq(projectAiCandidates.projectId, input.projectId),
        eq(projectAiCandidates.status, input.status),
      ];
      if (input.type)
        filters.push(eq(projectAiCandidates.candidateType, input.type));
      return database()
        .select()
        .from(projectAiCandidates)
        .where(and(...filters))
        .orderBy(desc(projectAiCandidates.id));
    }),

  aiReviewQueue: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        type: z.enum(candidateTypes).optional(),
        view: z.enum(["pending", "processed"]).default("pending"),
        scope: z.enum(["latest", "history", "all"]).optional(),
        aiRunId: z.number().int().positive().optional(),
        cursor: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(200).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      const [runRows, sourceRows, runCounts] = await Promise.all([
        database()
          .select({
            id: projectAiRuns.id,
            status: projectAiRuns.status,
            createdAt: projectAiRuns.createdAt,
            baseMemoryRevision: projectAiRuns.baseMemoryRevision,
            sourceScopeJson: projectAiRuns.sourceScopeJson,
          })
          .from(projectAiRuns)
          .where(eq(projectAiRuns.projectId, input.projectId))
          .orderBy(desc(projectAiRuns.createdAt), desc(projectAiRuns.id)),
        database()
          .select({ id: sourceDocuments.id, title: sourceDocuments.title })
          .from(sourceDocuments)
          .where(eq(sourceDocuments.projectId, input.projectId)),
        database()
          .select({
            aiRunId: projectAiCandidates.aiRunId,
            status: projectAiCandidates.status,
            count: sql<number>`count(*)`,
          })
          .from(projectAiCandidates)
          .where(eq(projectAiCandidates.projectId, input.projectId))
          .groupBy(projectAiCandidates.aiRunId, projectAiCandidates.status),
      ]);
      const latestRunId = runRows[0]?.id ?? null;
      const scope =
        input.scope ?? (input.view === "pending" ? "latest" : "all");
      if (input.aiRunId && !runRows.some(run => run.id === input.aiRunId))
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "分析批次不存在或不属于当前项目",
        });
      if (
        input.aiRunId &&
        ((scope === "latest" && input.aiRunId !== latestRunId) ||
          (scope === "history" && input.aiRunId === latestRunId))
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "分析批次不属于当前查看范围",
        });
      const runs = runRows.map(run => {
        const counts = runCounts.filter(count => count.aiRunId === run.id);
        return {
          ...run,
          sources: sourceRows.filter(source =>
            run.sourceScopeJson.includes(source.id)
          ),
          pendingCount: counts
            .filter(count => count.status === "pending")
            .reduce((sum, count) => sum + Number(count.count), 0),
          processedCount: counts
            .filter(count => count.status !== "pending")
            .reduce((sum, count) => sum + Number(count.count), 0),
        };
      });
      const latestPending = runs[0]?.pendingCount ?? 0;
      const historicalPending = runCounts
        .filter(
          count => count.status === "pending" && count.aiRunId !== latestRunId
        )
        .reduce((sum, count) => sum + Number(count.count), 0);
      const processedTotal = runCounts
        .filter(count => count.status !== "pending")
        .reduce((sum, count) => sum + Number(count.count), 0);
      const statuses =
        input.view === "pending" ? ["pending"] : ["accepted", "rejected"];
      const baseFilters = [
        eq(projectAiCandidates.projectId, input.projectId),
        inArray(projectAiCandidates.status, statuses),
      ];
      if (scope === "latest")
        baseFilters.push(
          latestRunId ? eq(projectAiCandidates.aiRunId, latestRunId) : sql`0`
        );
      if (scope === "history" && latestRunId)
        baseFilters.push(ne(projectAiCandidates.aiRunId, latestRunId));
      if (input.aiRunId)
        baseFilters.push(eq(projectAiCandidates.aiRunId, input.aiRunId));
      const listFilters = [...baseFilters];
      if (input.type)
        listFilters.push(eq(projectAiCandidates.candidateType, input.type));
      if (input.cursor)
        listFilters.push(lt(projectAiCandidates.id, input.cursor));
      const pageRows = await database()
        .select({
          candidate: projectAiCandidates,
          sourceTitle: sourceDocuments.title,
          reviewerName: users.displayName,
          reviewerUsername: users.username,
        })
        .from(projectAiCandidates)
        .innerJoin(
          sourceDocuments,
          eq(sourceDocuments.id, projectAiCandidates.sourceDocumentId)
        )
        .leftJoin(users, eq(users.id, projectAiCandidates.reviewedBy))
        .where(and(...listFilters))
        .orderBy(desc(projectAiCandidates.id))
        .limit(input.limit + 1);
      const rows = pageRows.slice(0, input.limit);
      const countRows = await database()
        .select({
          type: projectAiCandidates.candidateType,
          value: sql<number>`count(*)`,
        })
        .from(projectAiCandidates)
        .where(and(...baseFilters))
        .groupBy(projectAiCandidates.candidateType);
      const targetIds = rows
        .map(row => row.candidate.targetEntityId)
        .filter((id): id is number => Boolean(id));
      const [
        projectRows,
        requirementRows,
        decisionRows,
        planRows,
        riskRows,
        stakeholderRows,
        deliveryRows,
      ] = await Promise.all([
        database()
          .select()
          .from(projects)
          .where(eq(projects.id, input.projectId)),
        targetIds.length
          ? database()
              .select()
              .from(requirements)
              .where(
                and(
                  eq(requirements.projectId, input.projectId),
                  inArray(requirements.id, targetIds)
                )
              )
          : [],
        targetIds.length
          ? database()
              .select()
              .from(decisions)
              .where(
                and(
                  eq(decisions.projectId, input.projectId),
                  inArray(decisions.id, targetIds)
                )
              )
          : [],
        targetIds.length
          ? database()
              .select()
              .from(projectPlanItems)
              .where(
                and(
                  eq(projectPlanItems.projectId, input.projectId),
                  inArray(projectPlanItems.id, targetIds)
                )
              )
          : [],
        targetIds.length
          ? database()
              .select()
              .from(projectRisks)
              .where(
                and(
                  eq(projectRisks.projectId, input.projectId),
                  inArray(projectRisks.id, targetIds)
                )
              )
          : [],
        targetIds.length
          ? database()
              .select()
              .from(projectStakeholders)
              .where(
                and(
                  eq(projectStakeholders.projectId, input.projectId),
                  inArray(projectStakeholders.id, targetIds)
                )
              )
          : [],
        targetIds.length
          ? database()
              .select()
              .from(deliveryVersions)
              .where(
                and(
                  eq(deliveryVersions.projectId, input.projectId),
                  inArray(deliveryVersions.id, targetIds)
                )
              )
          : [],
      ]);
      const currentTargets = new Map<string, Record<string, unknown>>();
      if (projectRows[0])
        currentTargets.set(
          `project_profile:${projectRows[0].id}`,
          projectRows[0]
        );
      for (const row of requirementRows)
        currentTargets.set(`requirement:${row.id}`, row);
      for (const row of decisionRows)
        currentTargets.set(`decision:${row.id}`, row);
      for (const row of planRows)
        currentTargets.set(
          `${row.itemType === "phase" ? "plan_phase" : "action_item"}:${row.id}`,
          row
        );
      for (const row of riskRows) currentTargets.set(`risk:${row.id}`, row);
      for (const row of stakeholderRows)
        currentTargets.set(`stakeholder:${row.id}`, row);
      for (const row of deliveryRows)
        currentTargets.set(`delivery_draft:${row.id}`, row);
      const counts = Object.fromEntries(
        candidateTypes.map(type => [type, 0])
      ) as Record<(typeof candidateTypes)[number], number>;
      for (const row of countRows) {
        if (
          candidateTypes.includes(row.type as (typeof candidateTypes)[number])
        )
          counts[row.type as (typeof candidateTypes)[number]] = Number(
            row.value
          );
      }
      const pageRunIds = [...new Set(rows.map(row => row.candidate.aiRunId))];
      // Dependency diagnosis needs keys, never complete payloads of other rows.
      const dependencyRows = pageRunIds.length
        ? await database().select({
            aiRunId: projectAiCandidates.aiRunId,
            type: projectAiCandidates.candidateType,
            candidateKey: sql<string | null>`coalesce(${projectAiCandidates.candidateKey}, json_extract(${projectAiCandidates.payloadJson}, '$.candidateKey'))`,
          }).from(projectAiCandidates).where(and(
            eq(projectAiCandidates.projectId, input.projectId),
            inArray(projectAiCandidates.aiRunId, pageRunIds),
            eq(projectAiCandidates.status, "pending"),
          ))
        : [];
      return {
        items: rows.map(({ candidate, ...extra }) => ({
          ...candidate,
          missingDependencyKeys: candidate.status === "pending" ? missingSuggestionDependencies(candidate.payloadJson as unknown as Parameters<typeof missingSuggestionDependencies>[0], dependencyRows.filter(row => row.aiRunId === candidate.aiRunId)) : [],
          payloadJson: candidateReviewPayload(candidate.payloadJson),
          evidenceQuote: undefined,
          evidenceLocatorJson: undefined,
          reviewerName: extra.reviewerName ?? extra.reviewerUsername ?? null,
          sourceTitle: extra.sourceTitle,
          currentValue:
            candidate.targetEntityId != null
              ? (currentTargets.get(
                  `${candidate.candidateType}:${candidate.targetEntityId}`
                ) ?? null)
              : null,
        })),
        counts,
        total: Object.values(counts).reduce((sum, value) => sum + value, 0),
        nextCursor:
          pageRows.length > input.limit ? rows.at(-1)?.candidate.id : undefined,
        scope,
        latestRunId,
        runs,
        latestPending,
        historicalPending,
        processedTotal,
      };
    }),

  aiCandidateEvidence: protectedQuery
    .input(z.object({ candidateId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      const rows = await database()
        .select({
          candidate: projectAiCandidates,
          sourceTitle: sourceDocuments.title,
        })
        .from(projectAiCandidates)
        .innerJoin(
          sourceDocuments,
          eq(sourceDocuments.id, projectAiCandidates.sourceDocumentId)
        )
        .where(eq(projectAiCandidates.id, input.candidateId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
      await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].candidate.projectId,
        "edit"
      );
      return {
        sourceDocumentId: rows[0].candidate.sourceDocumentId,
        sourceTitle: rows[0].sourceTitle,
        evidenceQuote: rows[0].candidate.evidenceQuote,
        evidenceLocator: rows[0].candidate.evidenceLocatorJson,
      };
    }),

  batchAcceptAiCandidates: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        type: z.enum(candidateTypes),
        items: z
          .array(
            z.object({
              candidateId: z.number().int().positive(),
              expectedVersion: z.number().int().nonnegative(),
            })
          )
          .min(1)
          .max(50),
        targetMode: z.enum(["draft", "confirm"]).optional(),
        phaseId: z.number().int().positive().optional(),
        ownerUserId: z.number().int().positive().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      if (
        new Set(input.items.map(item => item.candidateId)).size !==
        input.items.length
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "批量选择中存在重复项",
        });
      if (input.type === "action_item" && !input.phaseId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "批量确认任务时必须选择所属项目阶段",
        });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
      );
      if (
        input.ownerUserId &&
        !(await listProjectMembers(input.projectId)).some(
          member => member.userId === input.ownerUserId
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "负责人必须是当前项目成员",
        });
      const candidateRows = await database()
        .select()
        .from(projectAiCandidates)
        .where(
          and(
            eq(projectAiCandidates.projectId, input.projectId),
            inArray(
              projectAiCandidates.id,
              input.items.map(item => item.candidateId)
            )
          )
        );
      const candidatesById = new Map(candidateRows.map(row => [row.id, row]));
      if (new Set(candidateRows.map(row => row.aiRunId)).size > 1)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "不同分析批次不能混合批量确认，请先选择一个批次",
        });
      const parsedItems = [];
      for (const requested of input.items) {
        const candidate = candidatesById.get(requested.candidateId);
        if (!candidate)
          throw new TRPCError({ code: "NOT_FOUND", message: "部分候选不存在" });
        if (
          candidate.status !== "pending" ||
          candidate.version !== requested.expectedVersion
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "部分候选已被其他人处理，请刷新后重试",
          });
        if (candidate.candidateType !== input.type)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "一键确认只能处理同一类型的建议",
          });
        if (candidate.baseMemoryRevision !== access.project.memoryRevision)
          throw new TRPCError({
            code: "CONFLICT",
            message: "该批建议基于旧版本项目生成，请重新分析或逐条核对合并",
          });
        if (candidate.duplicateOfId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "疑似重复项需要逐条确认，不能批量新建",
          });
        const parsed = ProjectAiCandidateSchema.safeParse(
          candidate.payloadJson
        );
        if (!parsed.success || parsed.data.type !== input.type)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分候选内容不符合数据规则",
          });
        const evidenceRows = await database()
          .select({ content: sourceDocumentExtractions.contentText })
          .from(sourceDocumentExtractions)
          .innerJoin(
            sourceDocuments,
            eq(sourceDocuments.id, sourceDocumentExtractions.sourceDocumentId)
          )
          .where(
            and(
              eq(
                sourceDocumentExtractions.sourceDocumentId,
                parsed.data.sourceDocumentId
              ),
              eq(sourceDocuments.projectId, input.projectId),
              inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
            )
          )
          .orderBy(desc(sourceDocumentExtractions.version))
          .limit(1);
        if (
          !evidenceRows[0]?.content ||
          !quoteExists(evidenceRows[0].content, parsed.data.evidenceQuote)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分候选已无法在资料中定位证据",
          });
        parsedItems.push({ candidate, payload: parsed.data });
      }
      try {
        return acceptProjectCandidatesBatch({
          project: access.project,
          actorId: ctx.user.id,
          items: parsedItems,
          targetMode: input.targetMode,
          phaseId: input.phaseId,
          ownerUserId: input.ownerUserId,
        });
      } catch (error) {
        throw new TRPCError({
          code: String(error).includes("其他人") ? "CONFLICT" : "BAD_REQUEST",
          message: error instanceof Error ? error.message : "批量确认失败",
        });
      }
    }),

  previewAiReviewBatch: protectedQuery
    .input(aiReviewBatchSchema)
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertProjectAiOrganizerEnabled();
      assertAiAudience(ctx.user);
      const prepared = await prepareAiReviewBatch(ctx.user, input);
      return {
        valid: true as const,
        aiRunId: prepared.run.id,
        memoryRevision: prepared.access.project.memoryRevision,
        selectedCount: prepared.parsedItems.length,
        counts: prepared.counts,
        willWrite: candidateTypes
          .filter(type => prepared.counts[type] > 0)
          .map(type => ({ type, count: prepared.counts[type] })),
        warnings: prepared.parsedItems.flatMap(item =>
          item.candidate.candidateType === "action_item" && !item.ownerUserId
            ? [
                `任务“${String((item.payload as { title?: string }).title ?? item.candidate.id)}”尚未分配负责人`,
              ]
            : []
        ),
      };
    }),

  commitAiReviewBatch: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        aiRunId: z.number().int().positive(),
        expectedMemoryRevision: z.number().int().nonnegative(),
        items: z
          .array(
            z.object({
              candidateId: z.number().int().positive(),
              expectedVersion: z.number().int().nonnegative(),
              editedPayload: z.unknown().optional(),
              targetMode: z.enum(["draft", "confirm"]).optional(),
              phaseId: z.number().int().positive().optional(),
              ownerUserId: z.number().int().positive().nullable().optional(),
            })
          )
          .min(1)
          .max(100),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertProjectAiOrganizerEnabled();
      assertAiAudience(ctx.user);
      if (
        new Set(input.items.map(item => item.candidateId)).size !==
        input.items.length
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "选择项中存在重复候选",
        });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
      );
      if (access.project.memoryRevision !== input.expectedMemoryRevision)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目在分析后已发生变化，请重新分析或逐条合并",
        });
      const run = await database()
        .select()
        .from(projectAiRuns)
        .where(
          and(
            eq(projectAiRuns.id, input.aiRunId),
            eq(projectAiRuns.projectId, input.projectId)
          )
        )
        .limit(1)
        .then(rows => rows[0]);
      if (!run || run.status !== "done")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "AI分析尚未完成",
        });
      if (run.baseMemoryRevision !== input.expectedMemoryRevision)
        throw new TRPCError({
          code: "CONFLICT",
          message: "该批建议基于旧版本项目生成，请重新分析",
        });
      const members = await listProjectMembers(input.projectId);
      const memberIds = new Set(members.map(member => member.userId));
      const rows = await database()
        .select()
        .from(projectAiCandidates)
        .where(
          and(
            eq(projectAiCandidates.projectId, input.projectId),
            eq(projectAiCandidates.aiRunId, input.aiRunId),
            inArray(
              projectAiCandidates.id,
              input.items.map(item => item.candidateId)
            )
          )
        );
      const byId = new Map(rows.map(row => [row.id, row]));
      const parsedItems = [];
      for (const requested of input.items) {
        const candidate = byId.get(requested.candidateId);
        if (!candidate)
          throw new TRPCError({ code: "NOT_FOUND", message: "部分候选不存在" });
        if (
          candidate.status !== "pending" ||
          candidate.version !== requested.expectedVersion
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "部分候选已被其他人处理",
          });
        if (
          candidate.duplicateOfId ||
          ["conflict", "possible_duplicate"].includes(candidate.operationType)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "冲突或可能重复的建议必须逐条处理",
          });
        if (requested.ownerUserId && !memberIds.has(requested.ownerUserId))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "负责人必须是当前项目成员",
          });
        const parsed = ProjectAiCandidateSchema.safeParse({
          ...candidate.payloadJson,
          ...(requested.editedPayload &&
          typeof requested.editedPayload === "object"
            ? requested.editedPayload
            : {}),
          sourceDocumentId: candidate.sourceDocumentId,
          evidenceQuote: candidate.evidenceQuote,
          evidenceLocator: candidate.evidenceLocatorJson,
        });
        if (!parsed.success || parsed.data.type !== candidate.candidateType)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分建议内容不符合数据规则",
          });
        const evidence = await database()
          .select({ content: sourceDocumentExtractions.contentText })
          .from(sourceDocumentExtractions)
          .where(
            and(
              eq(
                sourceDocumentExtractions.sourceDocumentId,
                candidate.sourceDocumentId
              ),
              inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
            )
          )
          .orderBy(desc(sourceDocumentExtractions.version))
          .limit(1)
          .then(values => values[0]);
        if (
          !evidence?.content ||
          !quoteExists(evidence.content, candidate.evidenceQuote)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分建议已无法定位原文证据",
          });
        parsedItems.push({
          candidate,
          payload: parsed.data,
          targetMode: requested.targetMode,
          phaseId: requested.phaseId,
          ownerUserId: requested.ownerUserId,
        });
      }
      try {
        return commitProjectReviewBatch({
          project: access.project,
          actorId: ctx.user.id,
          aiRunId: input.aiRunId,
          items: parsedItems,
        });
      } catch (error) {
        throw new TRPCError({
          code: String(error).includes("其他人") ? "CONFLICT" : "BAD_REQUEST",
          message:
            error instanceof Error ? error.message : "确认并写入项目失败",
        });
      }
    }),

  acceptAiCandidate: protectedQuery
    .input(
      z.object({
        candidateId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        editedPayload: z.unknown().optional(),
        targetMode: z.enum(["draft", "confirm"]).optional(),
        phaseId: z.number().int().positive().optional(),
        ownerUserId: z.number().int().positive().nullable().optional(),
        existingEntityId: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      const rows = await database()
        .select()
        .from(projectAiCandidates)
        .where(eq(projectAiCandidates.id, input.candidateId))
        .limit(1);
      const candidate = rows[0];
      if (!candidate)
        throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
      if (
        candidate.status !== "pending" ||
        candidate.version !== input.expectedVersion
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "候选已被其他人处理",
        });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        candidate.projectId,
        "manage"
      );
      if (
        input.ownerUserId &&
        !(await listProjectMembers(candidate.projectId)).some(
          member => member.userId === input.ownerUserId
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "负责人必须是当前项目成员",
        });
      const parsed = ProjectAiCandidateSchema.safeParse(
        input.editedPayload ?? candidate.payloadJson
      );
      if (!parsed.success || parsed.data.type !== candidate.candidateType)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "候选内容不符合当前类型的数据规则",
        });
      if (
        candidateDedupeKey(candidate.projectId, parsed.data) !==
          candidate.dedupeKey &&
        !input.editedPayload
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "候选内容校验失败",
        });
      const evidenceRows = await database()
        .select({ content: sourceDocumentExtractions.contentText })
        .from(sourceDocumentExtractions)
        .innerJoin(
          sourceDocuments,
          eq(sourceDocuments.id, sourceDocumentExtractions.sourceDocumentId)
        )
        .where(
          and(
            eq(
              sourceDocumentExtractions.sourceDocumentId,
              parsed.data.sourceDocumentId
            ),
            eq(sourceDocuments.projectId, candidate.projectId),
            inArray(sourceDocumentExtractions.status, ["ready", "confirmed"])
          )
        )
        .orderBy(desc(sourceDocumentExtractions.version))
        .limit(1);
      if (
        !evidenceRows[0]?.content ||
        !quoteExists(evidenceRows[0].content, parsed.data.evidenceQuote)
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "修改后的候选无法在解析正文中定位原文证据",
        });
      const entityType =
        parsed.data.type === "project_profile"
          ? "project"
          : parsed.data.type === "action_item"
            ? "project_task"
            : parsed.data.type === "plan_phase"
              ? "project_phase"
              : parsed.data.type === "progress_update"
                ? "project_progress"
                : parsed.data.type;
      try {
        return input.existingEntityId
          ? attachProjectCandidateEvidence({
              candidate,
              project: access.project,
              actorId: ctx.user.id,
              payload: parsed.data,
              entityType,
              entityId: input.existingEntityId,
            })
          : acceptProjectCandidate({
              candidate,
              project: access.project,
              actorId: ctx.user.id,
              payload: parsed.data,
              targetMode: input.targetMode,
              phaseId: input.phaseId,
              ownerUserId: input.ownerUserId,
            });
      } catch (error) {
        throw new TRPCError({
          code: String(error).includes("已被其他人")
            ? "CONFLICT"
            : "BAD_REQUEST",
          message: error instanceof Error ? error.message : "候选确认失败",
        });
      }
    }),

  rejectAiCandidate: protectedQuery
    .input(
      z.object({
        candidateId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(1000),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      const rows = await database()
        .select()
        .from(projectAiCandidates)
        .where(eq(projectAiCandidates.id, input.candidateId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "候选不存在" });
      await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].projectId,
        "manage"
      );
      const result = await database()
        .update(projectAiCandidates)
        .set({
          status: "rejected",
          reviewReason: input.reason,
          reviewedBy: ctx.user.id,
          reviewedAt: new Date(),
          version: sql`${projectAiCandidates.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projectAiCandidates.id, input.candidateId),
            eq(projectAiCandidates.status, "pending"),
            eq(projectAiCandidates.version, input.expectedVersion)
          )
        );
      if (result.changes !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "候选已被其他人处理",
        });
      return { ok: true };
    }),

  getSummary: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const rows = await database()
        .select()
        .from(projectSummaries)
        .where(
          and(
            eq(projectSummaries.projectId, input.projectId),
            eq(projectSummaries.status, "done")
          )
        )
        .orderBy(desc(projectSummaries.memoryRevision))
        .limit(1);
      return {
        item: rows[0] ?? null,
        stale:
          !rows[0] || rows[0].memoryRevision !== access.project.memoryRevision,
      };
    }),

  regenerateSummary: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
      );
      const job = await enqueueBackgroundJob({
        jobType: "project_summary_generate",
        businessKey: `project-summary:${input.projectId}:${access.project.memoryRevision}:${PROJECT_SUMMARY_PROMPT_VERSION}`,
        payload: {
          projectId: input.projectId,
          memoryRevision: access.project.memoryRevision,
        },
        createdBy: ctx.user.id,
        maxAttempts: 3,
      });
      if (job.status === "failed") await retryFailedJob(job.id);
      return { queued: true, memoryRevision: access.project.memoryRevision };
    }),

  search: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        query: z.string().trim().min(2).max(200),
        limit: z.number().int().min(1).max(30).default(15),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemorySearchEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      return searchProjectMemory(
        input.projectId,
        input.query,
        input.limit,
        access.canReadRaw
      );
    }),
};
