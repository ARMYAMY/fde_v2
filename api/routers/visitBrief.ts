import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { analysisTasks, customerGroups, visitBriefs } from "@db/schema";
import { enqueueAnalysis } from "../services/analysisWorker";
import { retryFailedTask } from "../services/analysisTaskLifecycle";
import { assertVisitAiAnalysisEnabled } from "../services/featureFlags";
import { withCustomerMutation, requireGroupChildWrite } from "../services/customerPolicy";
import { assertUnmaskedGroupWrite, projectGroupContacts } from "../application/customer/contactPrivacyProjection";

export const visitBriefRouter = createRouter({
  // ── 生成简报（异步任务）──
  generate: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .mutation(({ input, ctx }) => {
      const taskId = withCustomerMutation(db => {
        assertVisitAiAnalysisEnabled();
        requireGroupChildWrite(db, ctx.user, input.customerGroupId, "只能为自己负责的客户生成简报");
        const group = db
          .select({ id: customerGroups.id })
          .from(customerGroups)
          .where(eq(customerGroups.id, input.customerGroupId))
          .limit(1).all();
        if (group.length === 0) throw new Error("客户分组不存在");
        const t = db
          .insert(analysisTasks)
          .values({
            type: "visit_brief",
            customerGroupId: input.customerGroupId,
            status: "pending",
            createdBy: ctx.user.id,
          })
          .returning({ id: analysisTasks.id }).all();
        return t[0].id;
      });
      enqueueAnalysis(taskId);
      return { taskId };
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
      return projectGroupContacts(input.customerGroupId, {
        found: true as const,
        id: b.id,
        version: b.version,
        brief: b.briefJson,
        notes: b.notes,
        createdAt: b.createdAt,
      });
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
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      const rows = db
        .select({ customerGroupId: visitBriefs.customerGroupId, notes: visitBriefs.notes })
        .from(visitBriefs)
        .where(eq(visitBriefs.id, input.briefId))
        .limit(1).all();
      if (!rows[0]) throw new Error("简报不存在");
      requireGroupChildWrite(db, ctx.user, rows[0].customerGroupId, "只能修改自己负责的客户简报");
      assertUnmaskedGroupWrite(rows[0].customerGroupId, input.notes, rows[0].notes);
      db.update(visitBriefs).set({ notes: input.notes }).where(eq(visitBriefs.id, input.briefId)).run();
      return { success: true };
    })),
});
