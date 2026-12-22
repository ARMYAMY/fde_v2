import { packInput } from "@contracts/knowledgePack";
import { saveLegacyVisit } from "../application/knowledge-pack/adopt";
import { z } from "zod";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import {
  customers,
  pocScenarios,
  painPoints,
  aiOpportunities,
  talkTracks,
  faqItems,
  riskItems,
  stakeholders,
  openQuestions,
  customerStageHistory,
  weeklyProgress,
  fdeStaffProjects,
  transcripts,
  analysisTasks,
  actionItems,
  visitSummaries,
  customerGroups,
} from "@db/schema";
import { and, eq } from "drizzle-orm";
import { normalizeCustomerDataStakeholders } from "@contracts/stakeholders";
import { enqueueAnalysis } from "../services/analysisWorker";
import { assertCanWriteCustomer, assertVisitAtNotFuture } from "../services/customerPolicy";
import { env } from "../lib/env";
import { PENDING_VISIT_MATERIALS, saveVisitMaterialsInput } from "@contracts/visitMaterials";
import { getVisitMaterials, saveVisitMaterials } from "../services/visitMaterials";

import { listReadableVisits, readVisitBySlug, readVisitsByName, requireVisitRead } from "../application/customer/masterRead";

export const customerRouter = createRouter({
  saveVisitMaterials: protectedQuery
    .input(saveVisitMaterialsInput)
    .mutation(({ input, ctx }) => saveVisitMaterials(ctx.user, input)),

  getVisitMaterials: protectedQuery
    .input(z.object({ visitId: z.number().int().positive() }))
    .query(({ input, ctx }) => getVisitMaterials(ctx.user, input.visitId)),

  list: protectedQuery.query(({ ctx }) => listReadableVisits(ctx.user)),

  getBySlug: protectedQuery
    .input(z.object({ slug: z.string() }))
    .query(({ ctx, input }) => readVisitBySlug(ctx.user, input.slug)),

  listByName: protectedQuery
    .input(z.object({ name: z.string() }))
    .query(({ ctx, input }) => readVisitsByName(ctx.user, input.name)),

  // ── Create customer ─────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        slug: z.string().min(1).max(100),
        name: z.string().min(1).max(200),
        industry: z.string().max(100).optional(),
        summary: z.string().optional(),
        data: z.record(z.string(), z.unknown()),
        source: z.string().refine(source => source !== PENDING_VISIT_MATERIALS, "请通过拜访资料登记保存待整理记录").default("upload"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      // Check slug uniqueness
      const existing = await db
        .select()
        .from(customers)
        .where(eq(customers.slug, input.slug))
        .limit(1);
      if (existing.length > 0) {
        throw new Error("客户标识已存在");
      }
      await db.insert(customers).values({
        slug: input.slug,
        name: input.name,
        industry: input.industry || "未知行业",
        summary: input.summary || "",
        data: input.data,
        source: input.source,
        userId: ctx.user.id,
        createdByName: ctx.user.displayName || ctx.user.username,
      });
      return { success: true };
    }),

  // ── Update customer stage ───────────────────────
  updateStage: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        stageId: z.number().int(),
        note: z.string().optional(),
        changedBy: z.number().int().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();

      // Get current stage
      const customer = await db
        .select()
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .limit(1);

      if (customer.length === 0) {
        throw new Error("客户不存在");
      }
      assertCanWriteCustomer(ctx.user, customer[0], "只能修改自己创建的客户的阶段");

      const currentStageId = customer[0].stageId;

      // Only record history if stage actually changes
      if (currentStageId !== input.stageId) {
        // Insert stage history
        await db.insert(customerStageHistory).values({
          customerId: input.customerId,
          fromStageId: currentStageId,
          toStageId: input.stageId,
          changedBy: input.changedBy || null,
          note: input.note || null,
        });

        // Update customer's current stage
        await db
          .update(customers)
          .set({ stageId: input.stageId, updatedAt: new Date() })
          .where(eq(customers.id, input.customerId));
      }

      return { success: true };
    }),

  // ── Get stage history for a customer ────────────
  stageHistory: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input, ctx }) => {
      requireVisitRead(ctx.user, input.customerId);
      const db = getDb();
      const history = await db
        .select()
        .from(customerStageHistory)
        .where(eq(customerStageHistory.customerId, input.customerId))
        .orderBy(customerStageHistory.changedAt);
      return history;
    }),

  // ── Update customer ─────────────────────────────
  update: protectedQuery
    .input(
      z.object({
        slug: z.string(),
        name: z.string().optional(),
        industry: z.string().optional(),
        summary: z.string().optional(),
        data: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { slug, ...updates } = input;
      const found = await db
        .select({ id: customers.id, userId: customers.userId })
        .from(customers)
        .where(eq(customers.slug, slug))
        .limit(1);
      if (found.length === 0) {
        throw new Error("客户不存在");
      }
      assertCanWriteCustomer(ctx.user, found[0], "只能编辑自己创建的客户");
      const updateData: Record<string, unknown> = {};
      if (updates.name !== undefined) updateData.name = updates.name;
      if (updates.industry !== undefined) updateData.industry = updates.industry;
      if (updates.summary !== undefined) updateData.summary = updates.summary;
      if (updates.data !== undefined)
        updateData.data = normalizeCustomerDataStakeholders(updates.data);
      await db.update(customers).set(updateData).where(eq(customers.id, found[0].id));
      return { success: true };
    }),

  // ── Delete customer (cascades to all related tables in one transaction) ──
  delete: adminQuery
    .input(z.object({ slug: z.string() }))
    .mutation(async ({ input }) => {
      const db = getDb();

      // 先查出客户，拿到 id；不存在则明确报错
      const found = await db
        .select({ id: customers.id, name: customers.name })
        .from(customers)
        .where(eq(customers.slug, input.slug))
        .limit(1);
      if (found.length === 0) {
        throw new Error("客户不存在或已被删除");
      }
      const customerId = found[0].id;

      const runningTask = await db
        .select({ id: analysisTasks.id })
        .from(analysisTasks)
        .where(
          and(
            eq(analysisTasks.customerId, customerId),
            eq(analysisTasks.status, "running")
          )
        )
        .limit(1);
      if (runningTask.length > 0) {
        throw new Error("该拜访正在进行AI分析，请等待任务结束后再删除");
      }

      // 级联删除：事务保证"全部删除成功"或"整体回滚"，不会出现删一半的状态
      let removedDetails = 0;
      db.transaction((tx) => {
        const childTables = [
          pocScenarios,
          painPoints,
          aiOpportunities,
          talkTracks,
          faqItems,
          riskItems,
          stakeholders,
          openQuestions,
          weeklyProgress,
          customerStageHistory,
          fdeStaffProjects,
        ] as const;
        for (const table of childTables) {
          const result = tx
            .delete(table)
            .where(eq(table.customerId, customerId))
            .run();
          removedDetails += result.changes;
        }
        // 先清理直接引用拜访或总结的 v2.1 数据，再删除客户记录。
        removedDetails += tx
          .delete(actionItems)
          .where(eq(actionItems.sourceVisitId, customerId))
          .run().changes;
        removedDetails += tx
          .delete(analysisTasks)
          .where(eq(analysisTasks.customerId, customerId))
          .run().changes;
        removedDetails += tx
          .delete(visitSummaries)
          .where(eq(visitSummaries.customerId, customerId))
          .run().changes;
        removedDetails += tx
          .delete(transcripts)
          .where(eq(transcripts.customerId, customerId))
          .run().changes;
        tx.delete(customers).where(eq(customers.id, customerId)).run();
      });

      return { success: true, removedDetails };
    }),

  // ── Create customer from knowledge pack ─────────
  createFromPack: protectedQuery
    .input(
      packInput
    )
    .mutation(async ({ input, ctx }) => {
      // 未来 visitAt 会篡改客户组“最新拜访”归属，进而长期锁定组写权限；
      // 在任何写入前拒绝（保留历史补录）。
      assertVisitAtNotFuture(input.visitAt);
      const db = getDb();

      // Check slug uniqueness
      const existing = await db
        .select()
        .from(customers)
        .where(eq(customers.slug, input.slug))
        .limit(1);
      if (existing.length > 0) {
        throw new Error("该客户标识已存在，请修改拜访信息后重试");
      }

      // 创建人必须来自已认证上下文；兼容字段 input.userId 不作为授权依据。


      // v2.1：解析/创建客户分组（稳定客户身份）
      let customerGroupId: number | null = input.customerGroupId ?? null;
      if (!customerGroupId && input.newCustomerGroupName?.trim()) {
        const groupName = input.newCustomerGroupName.trim();
        const normalized = groupName
          .toLowerCase()
          .replace(/[\s\u3000]+/g, "")
          .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
          .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
        const existingGroup = await db
          .select()
          .from(customerGroups)
          .where(eq(customerGroups.normalizedName, normalized))
          .limit(1);
        if (existingGroup.length > 0) {
          customerGroupId = existingGroup[0].id;
        } else {
          const g = await db
            .insert(customerGroups)
            .values({ name: groupName, normalizedName: normalized })
            .returning({ id: customerGroups.id });
          customerGroupId = g[0].id;
        }
      }
      // 未显式指定分组时，按客户名兜底匹配已有分组
      if (!customerGroupId) {
        const normalized = input.name
          .trim()
          .toLowerCase()
          .replace(/[\s\u3000]+/g, "")
          .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
          .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
        const matched = await db
          .select()
          .from(customerGroups)
          .where(eq(customerGroups.normalizedName, normalized))
          .limit(1);
        if (matched.length > 0) customerGroupId = matched[0].id;
      }

      const { customerId, analysisTaskId } = saveLegacyVisit(ctx.user, input, customerGroupId);

      // 异步触发（不阻塞响应；进程崩溃由补偿扫描兜底）
      if (analysisTaskId != null) {
        enqueueAnalysis(analysisTaskId);
      }

      return {
        success: true,
        customerId,
        slug: input.slug,
        analysisTaskId,
        analysisDisabled: !!input.transcriptText?.trim() && !env.visitAiAnalysisEnabled,
      };
    }),
});
