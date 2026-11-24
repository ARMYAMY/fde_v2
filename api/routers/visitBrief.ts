import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { analysisTasks, customerGroups, visitBriefs } from "@db/schema";
import { enqueueAnalysis } from "../services/analysisWorker";
import { retryFailedTask } from "../services/analysisTaskLifecycle";
import { assertVisitAiAnalysisEnabled } from "../services/featureFlags";
import { requireCustomerGroupWrite } from "../services/customerPolicy";

export const visitBriefRouter = createRouter({
  // ── 生成简报（异步任务）──
  generate: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      assertVisitAiAnalysisEnabled();
      await requireCustomerGroupWrite(ctx.user, input.customerGroupId, "只能为自己负责的客户生成简报");
      const db = getDb();
      const group = await db
        .select({ id: customerGroups.id })
        .from(customerGroups)
        .where(eq(customerGroups.id, input.customerGroupId))
        .limit(1);
      if (group.length === 0) throw new Error("客户分组不存在");
      const t = await db
        .insert(analysisTasks)
        .values({
          type: "visit_brief",
          customerGroupId: input.customerGroupId,
          status: "pending",
          createdBy: ctx.user.id,
        })
        .returning({ id: analysisTasks.id });
      enqueueAnalysis(t[0].id);
      return { taskId: t[0].id };
    }),

  // ── 管理员人工重试最终失败任务 ──
  retryFailed: adminQuery
    .input(z.object({ taskId: z.number().int() }))
    .mutation(async ({ input }) => {
      await retryFailedTask(input.taskId, "visit_brief");
      return { success: true, taskId: input.taskId };
    }),

  // ── 最新简报 ──
  latest: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(visitBriefs)
        .where(
          and(eq(visitBriefs.customerGroupId, input.customerGroupId), eq(visitBriefs.isCurrent, 1))
        )
        .limit(1);
      const b = rows[0];
      if (!b) return { found: false as const };
      return {
        found: true as const,
        id: b.id,
        version: b.version,
        brief: b.briefJson,
        notes: b.notes,
        createdAt: b.createdAt,
      };
    }),

  // ── 历史版本 ──
  history: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select({
          id: visitBriefs.id,
          version: visitBriefs.version,
          isCurrent: visitBriefs.isCurrent,
          createdAt: visitBriefs.createdAt,
        })
        .from(visitBriefs)
        .where(eq(visitBriefs.customerGroupId, input.customerGroupId))
        .orderBy(desc(visitBriefs.version));
    }),

  // ── 人工备注 ──
  saveNotes: protectedQuery
    .input(z.object({ briefId: z.number().int(), notes: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const rows = await db
        .select({ customerGroupId: visitBriefs.customerGroupId })
        .from(visitBriefs)
        .where(eq(visitBriefs.id, input.briefId))
        .limit(1);
      if (!rows[0]) throw new Error("简报不存在");
      await requireCustomerGroupWrite(ctx.user, rows[0].customerGroupId, "只能修改自己负责的客户简报");
      await db.update(visitBriefs).set({ notes: input.notes }).where(eq(visitBriefs.id, input.briefId));
      return { success: true };
    }),
});
