import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  backgroundJobs,
  projectAiCandidates,
  projectAiRuns,
  projectSummaries,
  sourceDocumentExtractions,
  sourceDocuments,
  users,
} from "@db/schema";
import { ProjectAiCandidateSchema } from "@contracts/projectMemoryAi";
import { protectedQuery } from "../middleware";
import { env } from "../lib/env";
import { LLM_CONFIG } from "../lib/llm";
import {
  enqueueBackgroundJob,
  retryFailedJob,
} from "../services/backgroundJobs";
import {
  assertProjectDocumentParseEnabled,
  assertProjectMemoryAiEnabled,
  assertProjectMemorySearchEnabled,
} from "../services/featureFlags";
import {
  candidateDedupeKey,
  candidateReviewPayload,
  acceptProjectCandidate,
  acceptProjectCandidatesBatch,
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
  "requirement",
  "decision",
  "action_item",
  "risk",
  "stakeholder",
] as const;

async function sourceAndAccess(
  user: { id: number; role: string },
  sourceDocumentId: number,
  mode: "read" | "manage"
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

export const projectMemoryAiProcedures = {
  requestParse: protectedQuery
    .input(z.object({ sourceDocumentId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectDocumentParseEnabled();
      assertAiAudience(ctx.user);
      const { source } = await sourceAndAccess(
        ctx.user,
        input.sourceDocumentId,
        "manage"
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
      return rows[0] ?? null;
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
        "manage"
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
      return { ok: true };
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
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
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
      const rows = await database()
        .select({
          run: projectAiRuns,
          jobStatus: backgroundJobs.status,
          progress: backgroundJobs.progress,
          step: backgroundJobs.step,
        })
        .from(projectAiRuns)
        .leftJoin(
          backgroundJobs,
          sql`${backgroundJobs.businessKey} = ${`project-candidates:`} || ${projectAiRuns.id} || ${`:${PROJECT_AI_PROMPT_VERSION}`}`
        )
        .where(eq(projectAiRuns.id, input.aiRunId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "AI分析任务不存在" });
      await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].run.projectId,
        "manage"
      );
      return rows[0];
    }),

  aiInbox: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        type: z
          .enum([
            "requirement",
            "decision",
            "action_item",
            "risk",
            "stakeholder",
          ])
          .optional(),
        status: z.enum(["pending", "accepted", "rejected"]).default("pending"),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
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
        limit: z.number().int().min(1).max(200).default(200),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemoryAiEnabled();
      assertAiAudience(ctx.user);
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
      );
      const statuses =
        input.view === "pending" ? ["pending"] : ["accepted", "rejected"];
      const baseFilters = [
        eq(projectAiCandidates.projectId, input.projectId),
        inArray(projectAiCandidates.status, statuses),
      ];
      const listFilters = [...baseFilters];
      if (input.type)
        listFilters.push(eq(projectAiCandidates.candidateType, input.type));
      const rows = await database()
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
        .limit(input.limit);
      const countRows = await database()
        .select({
          type: projectAiCandidates.candidateType,
          value: sql<number>`count(*)`,
        })
        .from(projectAiCandidates)
        .where(and(...baseFilters))
        .groupBy(projectAiCandidates.candidateType);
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
      return {
        items: rows.map(({ candidate, ...extra }) => ({
          ...candidate,
          payloadJson: candidateReviewPayload(candidate.payloadJson),
          evidenceQuote: undefined,
          evidenceLocatorJson: undefined,
          reviewerName: extra.reviewerName ?? extra.reviewerUsername ?? null,
          sourceTitle: extra.sourceTitle,
        })),
        counts,
        total: Object.values(counts).reduce((sum, value) => sum + value, 0),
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
        "manage"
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
        parsed.data.type === "action_item" ? "project_task" : parsed.data.type;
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
