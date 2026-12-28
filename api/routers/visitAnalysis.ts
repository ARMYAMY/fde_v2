import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { analysisTasks, transcripts, visitSummaries } from "@db/schema";
import { enqueueAnalysis } from "../services/analysisWorker";
import { retryFailedTask } from "../services/analysisTaskLifecycle";
import {
  assertCanReadVisitRawData,
  assertCanReviewVisit,
  assertCanUseLegacyAnalysis,
} from "../services/visitAccessPolicy";
import { assertVisitAiAnalysisEnabled } from "../services/featureFlags";
import { appendVisitMaterialsInput, organizeVisitMaterialInput, reviewMaterialResultInput, visitMaterialReferenceInput, visitMaterialResultInput, visitMaterialVisitInput } from "@contracts/visitMaterialOrganization";
import { appendVisitMaterials, assertCanReadMaterialRun, getMaterialBatch, getMaterialResult, listMaterialBatches, materialOrganizationAvailability, organizeMaterialBatch, reviewMaterialResult } from "../application/customer/visitMaterialOrganization";
import { confirmedCommitmentsInput } from "@contracts/customerConfirmedCommitments";
import { readConfirmedCommitments } from "../application/customer/confirmedCommitments";
import { assertUnmaskedContactWrite, projectVisitContacts } from "../application/customer/contactPrivacyProjection";

export const visitAnalysisRouter = createRouter({
  confirmedCommitments: protectedQuery.input(confirmedCommitmentsInput)
    .query(async ({ input, ctx }) => projectVisitContacts(input.visitId, await readConfirmedCommitments(ctx.user, input))),
  materialOrganizationAvailability: protectedQuery.input(visitMaterialVisitInput)
    .query(({ input, ctx }) => projectVisitContacts(input.visitId, materialOrganizationAvailability(ctx.user, input))),
  listMaterialBatches: protectedQuery.input(visitMaterialVisitInput)
    .query(({ input, ctx }) => projectVisitContacts(input.visitId, listMaterialBatches(ctx.user, input))),
  getMaterialBatch: protectedQuery.input(visitMaterialReferenceInput)
    .query(({ input, ctx }) => getMaterialBatch(ctx.user, input)),
  appendVisitMaterials: protectedQuery.input(appendVisitMaterialsInput)
    .mutation(({ input, ctx }) => appendVisitMaterials(ctx.user, input)),
  materialResult: protectedQuery.input(visitMaterialResultInput)
    .query(async ({ input, ctx }) => projectVisitContacts(input.visitId, await getMaterialResult(ctx.user, input))),
  reviewMaterialResult: protectedQuery.input(reviewMaterialResultInput)
    .mutation(async ({ input, ctx }) => projectVisitContacts(input.visitId, await reviewMaterialResult(ctx.user, input))),
  organizeMaterialBatch: protectedQuery.input(organizeVisitMaterialInput)
    .mutation(({ input, ctx }) => {
      const run = organizeMaterialBatch(ctx.user, input);
      if (run.enqueue) enqueueAnalysis(run.taskId);
      return { taskId: run.taskId, taskVersion: run.taskVersion, done: run.done };
    }),
  // ── 手动触发分析（幂等：已有 current 版本需 force）──
  analyze: protectedQuery
    .input(z.object({ customerId: z.number().int(), force: z.boolean().optional() }))
    .mutation(async ({ input, ctx }) => {
      assertVisitAiAnalysisEnabled();
      await assertCanUseLegacyAnalysis(ctx.user, input.customerId);
      const db = getDb();
      const existing = await db
        .select({ id: visitSummaries.id })
        .from(visitSummaries)
        .where(and(eq(visitSummaries.customerId, input.customerId), eq(visitSummaries.isCurrent, 1)))
        .limit(1);
      if (existing.length > 0 && !input.force) {
        throw new Error("该拜访已有分析结果，如需重新分析请使用 force");
      }
      const t = await db
        .insert(analysisTasks)
        .values({
          type: "visit_analysis",
          customerId: input.customerId,
          status: "pending",
          createdBy: ctx.user.id,
        })
        .returning({ id: analysisTasks.id });
      enqueueAnalysis(t[0].id);
      return { taskId: t[0].id };
    }),

  // ── 任务状态轮询 ──
  status: protectedQuery
    .input(z.object({ taskId: z.number().int() }))
    .query(async ({ input, ctx }) => {
      assertCanReadMaterialRun(ctx.user, input.taskId);
      const db = getDb();
      const rows = await db
        .select()
        .from(analysisTasks)
        .where(eq(analysisTasks.id, input.taskId))
        .limit(1);
      if (rows.length === 0) throw new Error("任务不存在");
      const t = rows[0];
      return {
        id: t.id,
        status: t.status,
        step: t.step,
        progress: t.progress,
        resultId: t.resultId,
        displayError: t.status === "failed" ? "分析失败，请联系管理员或重试" : undefined,
        detailError: ctx.user.role === "admin" ? t.errorMsg : undefined,
        retryCount: t.retryCount,
      };
    }),

  // ── 管理员人工重试最终失败任务 ──
  retryFailed: adminQuery
    .input(z.object({ taskId: z.number().int() }))
    .mutation(async ({ input }) => {
      await retryFailedTask(input.taskId, "visit_analysis");
      return { success: true, taskId: input.taskId };
    }),

  // ── 某次拜访的当前总结 + 环比 ──
  latest: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(visitSummaries)
        .where(and(eq(visitSummaries.customerId, input.customerId), eq(visitSummaries.isCurrent, 1)))
        .limit(1);
      const s = rows[0];
      if (!s) return { found: false as const };
      return projectVisitContacts(input.customerId, {
        found: true as const,
        id: s.id,
        version: s.version,
        summary: s.summaryJson,
        delta: s.deltaJson,
        stale: s.stale === 1,
        confirmState: s.confirmState,
        promptVersion: s.promptVersion,
        model: s.model,
        createdAt: s.createdAt,
      });
    }),

  // ── 某次拜访的全部历史版本 ──
  history: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select({
          id: visitSummaries.id,
          version: visitSummaries.version,
          isCurrent: visitSummaries.isCurrent,
          status: visitSummaries.status,
          confirmState: visitSummaries.confirmState,
          promptVersion: visitSummaries.promptVersion,
          createdAt: visitSummaries.createdAt,
        })
        .from(visitSummaries)
        .where(eq(visitSummaries.customerId, input.customerId))
        .orderBy(desc(visitSummaries.version));
      return rows;
    }),

  // ── 人工确认 / 驳回 ──
  confirm: protectedQuery
    .input(
      z.object({
        summaryId: z.number().int(),
        action: z.enum(["confirm", "reject"]),
        editedSummary: z.record(z.string(), z.unknown()).optional(), // human_edited
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(visitSummaries)
        .where(eq(visitSummaries.id, input.summaryId))
        .limit(1);
      if (rows.length === 0) throw new Error("总结不存在");
      await assertCanReviewVisit(ctx.user, rows[0].customerId);
      if (input.editedSummary) assertUnmaskedContactWrite(rows[0].customerId, input.editedSummary, rows[0].summaryJson);

      if (input.action === "confirm") {
        await db
          .update(visitSummaries)
          .set({ confirmState: "human_confirmed" })
          .where(eq(visitSummaries.id, input.summaryId));
      } else {
        // 驳回：置为非当前，触发重新生成由前端调 analyze force
        await db
          .update(visitSummaries)
          .set({ isCurrent: 0, confirmState: "ai_generated" })
          .where(eq(visitSummaries.id, input.summaryId));
      }

      if (input.editedSummary) {
        await db
          .update(visitSummaries)
          .set({ summaryJson: input.editedSummary, confirmState: "human_edited" })
          .where(eq(visitSummaries.id, input.summaryId));
      }
      return { success: true, by: ctx.user.username };
    }),

  // ── 重新生成（新版本，旧版本保留）──
  regenerate: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      assertVisitAiAnalysisEnabled();
      await assertCanUseLegacyAnalysis(ctx.user, input.customerId);
      const db = getDb();
      const t = await db
        .insert(analysisTasks)
        .values({
          type: "visit_analysis",
          customerId: input.customerId,
          status: "pending",
          createdBy: ctx.user.id,
        })
        .returning({ id: analysisTasks.id });
      enqueueAnalysis(t[0].id);
      return { taskId: t[0].id };
    }),

  // ── 某次拜访是否有原稿（决定能否分析）──
  hasTranscript: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select({ id: transcripts.id, source: transcripts.source })
        .from(transcripts)
        .where(eq(transcripts.customerId, input.customerId))
        .limit(1);
      return { has: rows.length > 0, source: rows[0]?.source ?? null };
    }),

  // ── 某次拜访是否有进行中/排队的分析任务（前端进度显示）──
  runningTask: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select({
          id: analysisTasks.id,
          status: analysisTasks.status,
          step: analysisTasks.step,
          progress: analysisTasks.progress,
        })
        .from(analysisTasks)
        .where(eq(analysisTasks.customerId, input.customerId))
        .orderBy(desc(analysisTasks.id))
        .limit(5);
      const running = rows.find((r) => r.status === "pending" || r.status === "running");
      return running ?? null;
    }),

  // ── 手动为老拜访补传原稿并触发分析 ──
  uploadTranscript: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        content: z.string().min(10),
        source: z.enum(["upload", "paste"]).default("paste"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCanUseLegacyAnalysis(ctx.user, input.customerId);
      const db = getDb();
      const existing = await db
        .select({ id: transcripts.id })
        .from(transcripts)
        .where(eq(transcripts.customerId, input.customerId))
        .limit(1);
      if (existing.length > 0) {
        await db
          .update(transcripts)
          .set({ content: input.content, source: input.source })
          .where(eq(transcripts.customerId, input.customerId));
      } else {
        await db.insert(transcripts).values({
          customerId: input.customerId,
          content: input.content,
          source: input.source,
        });
      }
      try {
        assertVisitAiAnalysisEnabled();
      } catch {
        return { taskId: null, analysisDisabled: true as const };
      }
      const t = await db
        .insert(analysisTasks)
        .values({
          type: "visit_analysis",
          customerId: input.customerId,
          status: "pending",
          createdBy: ctx.user.id,
        })
        .returning({ id: analysisTasks.id });
      enqueueAnalysis(t[0].id);
      return { taskId: t[0].id, analysisDisabled: false as const };
    }),

  // ── 查看某次拜访的原稿（供"查看原文"定位）──
  transcript: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input, ctx }) => {
      await assertCanReadVisitRawData(ctx.user, input.customerId);
      const db = getDb();
      const rows = await db
        .select()
        .from(transcripts)
        .where(eq(transcripts.customerId, input.customerId))
        .limit(1);
      if (rows.length === 0) return { found: false as const };
      return {
        found: true as const,
        content: rows[0].content,
        source: rows[0].source,
        createdAt: rows[0].createdAt,
      };
    }),
});
