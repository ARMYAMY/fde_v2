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

export const customerRouter = createRouter({
  saveVisitMaterials: protectedQuery
    .input(saveVisitMaterialsInput)
    .mutation(({ input, ctx }) => saveVisitMaterials(ctx.user, input)),

  getVisitMaterials: protectedQuery
    .input(z.object({ visitId: z.number().int().positive() }))
    .query(({ input, ctx }) => getVisitMaterials(ctx.user, input.visitId)),

  // ── List all customers ────────────────────────────
  list: protectedQuery.query(async () => {
    const db = getDb();
    return db
      .select({
        id: customers.id,
        slug: customers.slug,
        name: customers.name,
        industry: customers.industry,
        summary: customers.summary,
        data: customers.data,
        source: customers.source,
        userId: customers.userId,
        createdByName: customers.createdByName,
        meetingContext: customers.meetingContext,
        visitNumber: customers.visitNumber,
        visitPurpose: customers.visitPurpose,
        createdAt: customers.createdAt,
        updatedAt: customers.updatedAt,
      })
      .from(customers)
      .orderBy(customers.name);
  }),

  // ── Get single customer by slug ─────────────────
  getBySlug: protectedQuery
    .input(z.object({ slug: z.string() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select()
        .from(customers)
        .where(eq(customers.slug, input.slug))
        .limit(1);
      return result[0] || null;
    }),

  // ── List all visits by customer name ────────────
  listByName: protectedQuery
    .input(z.object({ name: z.string() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(customers)
        .where(eq(customers.name, input.name))
        .orderBy(customers.createdAt);
    }),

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
    .query(async ({ input }) => {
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
      z.object({
        slug: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        industry: z.string().max(100).optional(),
        summary: z.string().optional(),
        data: z.record(z.string(), z.unknown()),
        userId: z.number().optional(),
        meetingContext: z.string().optional(),
        visitNumber: z.number().int().optional(),
        visitPurpose: z.string().optional(),
        // v2.1 新增（均为可选，保证旧前端兼容）
        transcriptText: z.string().optional(),       // 拜访原稿（后端 AI 分析的原材料）
        transcriptSource: z.enum(["upload", "paste"]).optional(),
        customerGroupId: z.number().int().optional(), // 已有客户分组（下拉选择）
        newCustomerGroupName: z.string().max(200).optional(), // 或新建分组
        visitAt: z.number().int().optional(),         // 真实拜访时间（unix 秒）
      })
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
      const createdByName = ctx.user.displayName || ctx.user.username;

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

      // Build meeting context from visit number + purpose
      const meetingContextParts: string[] = [];
      if (input.visitNumber) {
        meetingContextParts.push(`第${input.visitNumber}次拜访`);
      }
      if (input.visitPurpose?.trim()) {
        meetingContextParts.push(input.visitPurpose.trim());
      }
      const meetingContext = meetingContextParts.join(' - ') || input.meetingContext || null;

      // 1. Insert customer
      const result = await db.insert(customers).values({
        slug: input.slug,
        name: input.name,
        industry: input.industry || "未知行业",
        summary: input.summary || "",
        data: input.data,
        source: "upload",
        userId: ctx.user.id,
        createdByName: createdByName,
        meetingContext: meetingContext,
        visitNumber: input.visitNumber || null,
        visitPurpose: input.visitPurpose || null,
        visitAt: input.visitAt ? new Date(input.visitAt * 1000) : new Date(),
        customerGroupId,
      }).returning({ id: customers.id });

      const customerId = result[0].id;
      const d = input.data;

      // Helper: extract string[] from data field
      const strArr = (v: unknown): string[] => {
        if (Array.isArray(v)) return v.filter((i): i is string => typeof i === "string");
        return [];
      };

      // Helper: extract array of objects from data field
      const objArr = (v: unknown): Array<Record<string, unknown>> => {
        if (Array.isArray(v)) return v.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null);
        return [];
      };

      // 2. Insert POC Scenarios
      const pocList = objArr(d.priority_poc_scenarios);
      if (pocList.length > 0) {
        for (const poc of pocList) {
          await db.insert(pocScenarios).values({
            customerId,
            name: String(poc.name || ""),
            goal: poc.goal ? String(poc.goal) : null,
            successCriteria: strArr(poc.success_criteria),
            steps: strArr(poc.steps),
            keyPoints: strArr(poc.key_points),
            likelyQuestions: strArr(poc.likely_questions),
          });
        }
      }

      // 3. Insert Pain Points
      const painList = objArr(d.business_pain_points);
      if (painList.length > 0) {
        for (const pain of painList) {
          const evidence = pain.evidence as Record<string, unknown> | undefined;
          await db.insert(painPoints).values({
            customerId,
            pain: String(pain.pain || ""),
            impact: pain.impact ? String(pain.impact) : null,
            urgency: String(pain.urgency || "medium"),
            evidenceQuote: evidence?.quote ? String(evidence.quote) : null,
            evidenceConclusion: evidence?.conclusion ? String(evidence.conclusion) : null,
          });
        }
      }

      // 4. Insert AI Opportunities
      const oppList = objArr(d.ai_opportunities);
      if (oppList.length > 0) {
        for (const opp of oppList) {
          await db.insert(aiOpportunities).values({
            customerId,
            scenario: String(opp.scenario || ""),
            type: String(opp.type || "explicit"),
            priority: String(opp.priority || "P1"),
            value: opp.value ? String(opp.value) : null,
            difficulty: opp.difficulty ? String(opp.difficulty) : null,
            risk: opp.risk ? String(opp.risk) : null,
          });
        }
      }

      // 5. Insert Talk Tracks
      const talkList = objArr(d.talk_tracks);
      if (talkList.length > 0) {
        for (const talk of talkList) {
          await db.insert(talkTracks).values({
            customerId,
            scene: talk.scene ? String(talk.scene) : null,
            script: String(talk.script || ""),
            type: String(talk.type || "value_guidance"),
            intent: talk.intent ? String(talk.intent) : null,
            risk: talk.risk ? String(talk.risk) : null,
          });
        }
      }

      // 6. Insert FAQ Items
      const faqList = objArr(d.faq);
      if (faqList.length > 0) {
        for (const faq of faqList) {
          await db.insert(faqItems).values({
            customerId,
            question: String(faq.question || ""),
            answer: String(faq.answer || ""),
            risk: String(faq.risk || "low"),
            needsInternalConfirmation: faq.needs_internal_confirmation === true ? 1 : 0,
          });
        }
      }

      // 7. Insert Risk Items
      const riskList = objArr(d.risks);
      if (riskList.length > 0) {
        for (const risk of riskList) {
          await db.insert(riskItems).values({
            customerId,
            risk: String(risk.risk || ""),
            level: String(risk.level || "medium"),
            category: String(risk.category || "general"),
            mitigation: risk.mitigation ? String(risk.mitigation) : null,
          });
        }
      }

      // 8. Insert Stakeholders
      const stkList = objArr(d.stakeholders);
      if (stkList.length > 0) {
        for (const stk of stkList) {
          const evidence = stk.evidence as Record<string, unknown> | undefined;
          await db.insert(stakeholders).values({
            customerId,
            role: String(stk.role || ""),
            speaker: stk.speaker ? String(stk.speaker) : null,
            influence: String(stk.influence || "medium"),
            attitude: stk.attitude ? String(stk.attitude) : null,
            concerns: strArr(stk.concerns),
            evidenceQuote: evidence?.quote ? String(evidence.quote) : null,
          });
        }
      }

      // 9. Insert Open Questions
      // Handle both string[] and {question, ...}[] formats
      const rawQuestions = Array.isArray(d.open_questions) ? d.open_questions : [];
      const questionsToInsert: string[] = [];
      for (const q of rawQuestions) {
        if (typeof q === "string") {
          questionsToInsert.push(q);
        } else if (typeof q === "object" && q !== null) {
          const qObj = q as Record<string, unknown>;
          if (typeof qObj.question === "string") {
            questionsToInsert.push(qObj.question);
          }
        }
      }
      if (questionsToInsert.length > 0) {
        for (const q of questionsToInsert) {
          await db.insert(openQuestions).values({
            customerId,
            question: q,
          });
        }
      }

      // 10. v2.1：存储原稿并创建 AI 分析任务（同事务语义：全部成功后立即返回，AI 后台异步跑）
      let analysisTaskId: number | null = null;
      if (input.transcriptText?.trim()) {
        await db.insert(transcripts).values({
          customerId,
          content: input.transcriptText,
          source: input.transcriptSource || "upload",
        });
        if (env.visitAiAnalysisEnabled) {
          const t = await db
            .insert(analysisTasks)
            .values({
              type: "visit_analysis",
              customerId,
              status: "pending",
              createdBy: ctx.user.id,
            })
            .returning({ id: analysisTasks.id });
          analysisTaskId = t[0].id;
        }
      }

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
