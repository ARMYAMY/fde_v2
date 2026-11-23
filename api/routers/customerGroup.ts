import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { asc, desc, eq, sql } from "drizzle-orm";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";
import {
  businessStateHistory,
  customerGroups,
  customers,
  customerStageHistory,
  stages,
} from "@db/schema";
import {
  canWriteCustomerGroup,
  requireCustomerGroupWrite,
} from "../services/customerPolicy";

export const customerGroupRouter = createRouter({
  // ── 全部客户分组（供录入页下拉选择）──
  // 兜底：历史数据里的 customers 可能尚未回填 customer_group_id（migrate-v2 只在
  // 部署路径上执行）。这里按客户名幂等地补建分组并回填，保证下拉不为空。
  list: protectedQuery.query(async () => {
    const db = getDb();
    const orphans = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(sql`${customers.customerGroupId} IS NULL`);
    for (const orphan of orphans) {
      const normalized = normalizeCustomerGroupName(orphan.name);
      const existing = await db
        .select({ id: customerGroups.id })
        .from(customerGroups)
        .where(eq(customerGroups.normalizedName, normalized))
        .limit(1);
      let groupId = existing[0]?.id;
      if (!groupId) {
        const inserted = await db
          .insert(customerGroups)
          .values({ name: orphan.name, normalizedName: normalized })
          .returning({ id: customerGroups.id });
        groupId = inserted[0].id;
      }
      await db
        .update(customers)
        .set({ customerGroupId: groupId, updatedAt: new Date() })
        .where(eq(customers.id, orphan.id));
    }
    // 口径：v2.1 中一行 customers 就是一次真实拜访（每行有独立 visit_at / 原稿 /
    // 拜访总结；同次拜访补材料属于同一行的增量，见 #78），没有独立的 visits 表。
    // 用显式 LEFT JOIN + GROUP BY 计数：不用相关子查询，避免 SQLite 把未限定表名的
    // "id" 解析成内层 customers.id，导致每组都数到全表客户（#82）。
    const groups = await db
      .select({
        id: customerGroups.id,
        name: customerGroups.name,
        visitCount: sql<number>`count(${customers.id})`,
        lastVisitAt: sql<number | null>`max(${customers.visitAt})`,
      })
      .from(customerGroups)
      .leftJoin(customers, eq(customers.customerGroupId, customerGroups.id))
      .groupBy(customerGroups.id)
      .orderBy(desc(customerGroups.updatedAt));
    return groups;
  }),

  // ── 新建分组（重名时返回已有分组，幂等）──
  create: protectedQuery
    .input(z.object({ name: z.string().min(1).max(200) }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const normalized = normalizeCustomerGroupName(input.name);
      const existing = await db
        .select()
        .from(customerGroups)
        .where(eq(customerGroups.normalizedName, normalized))
        .limit(1);
      if (existing.length > 0) {
        return { id: existing[0].id, name: existing[0].name, existed: true };
      }
      const r = await db
        .insert(customerGroups)
        .values({ name: input.name.trim(), normalizedName: normalized })
        .returning({ id: customerGroups.id });
      return { id: r[0].id, name: input.name.trim(), existed: false };
    }),

  // ── 模糊搜索（录入页提示"是否就是 XX？"）──
  search: protectedQuery
    .input(z.object({ keyword: z.string().min(1) }))
    .query(async ({ input }) => {
      const db = getDb();
      const kw = normalizeCustomerGroupName(input.keyword);
      const all = await db
        .select({ id: customerGroups.id, name: customerGroups.name, normalizedName: customerGroups.normalizedName })
        .from(customerGroups);
      return all.filter((g) => g.normalizedName.includes(kw) || kw.includes(g.normalizedName));
    }),

  // ── 改名（编号不变，历史数据不断链，规范化名同步）──
  rename: protectedQuery
    .input(z.object({ id: z.number().int(), name: z.string().min(1).max(200) }))
    .mutation(async ({ input, ctx }) => {
      await requireCustomerGroupWrite(ctx.user, input.id, "只能修改自己负责的客户组");
      const db = getDb();
      const normalized = normalizeCustomerGroupName(input.name);
      const existing = await db
        .select({ id: customerGroups.id })
        .from(customerGroups)
        .where(eq(customerGroups.normalizedName, normalized))
        .limit(1);
      if (existing.length > 0 && existing[0].id !== input.id) {
        throw new TRPCError({ code: "CONFLICT", message: "已存在同名客户组" });
      }
      await db
        .update(customerGroups)
        .set({ name: input.name.trim(), normalizedName: normalized, updatedAt: new Date() })
        .where(eq(customerGroups.id, input.id));
      return { success: true };
    }),

  // ── 某分组的全部拜访（按业务时间排序）──
  visits: protectedQuery
    .input(z.object({ groupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select({
          id: customers.id,
          slug: customers.slug,
          name: customers.name,
          industry: customers.industry,
          summary: customers.summary,
          meetingContext: customers.meetingContext,
          visitNumber: customers.visitNumber,
          visitPurpose: customers.visitPurpose,
          visitAt: customers.visitAt,
          stageId: customers.stageId,
          createdAt: customers.createdAt,
        })
        .from(customers)
        .where(eq(customers.customerGroupId, input.groupId))
        .orderBy(desc(customers.visitAt), desc(customers.id));
    }),

  getBusinessState: protectedQuery
    .input(z.object({ groupId: z.number().int() }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const groups = await db
        .select()
        .from(customerGroups)
        .where(eq(customerGroups.id, input.groupId))
        .limit(1);
      if (!groups[0]) throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
      const visits = await db
        .select({ id: customers.id, stageId: customers.stageId })
        .from(customers)
        .where(eq(customers.customerGroupId, input.groupId))
        .orderBy(desc(customers.visitAt), desc(customers.id))
        .limit(1);
      const history = await db
        .select()
        .from(businessStateHistory)
        .where(eq(businessStateHistory.customerGroupId, input.groupId))
        .orderBy(desc(businessStateHistory.createdAt))
        .limit(20);
      return {
        ...groups[0],
        currentStageId: visits[0]?.stageId ?? null,
        canWrite: await canWriteCustomerGroup(ctx.user, input.groupId),
        history,
      };
    }),

  setStage: protectedQuery
    .input(z.object({ groupId: z.number().int(), stageId: z.number().int(), note: z.string().max(500).optional() }))
    .mutation(async ({ input, ctx }) => {
      await requireCustomerGroupWrite(ctx.user, input.groupId, "只能修改自己负责的客户组阶段");
      const db = getDb();
      const group = await db.select().from(customerGroups).where(eq(customerGroups.id, input.groupId)).limit(1);
      const stage = await db.select().from(stages).where(eq(stages.id, input.stageId)).limit(1);
      if (!group[0] || !stage[0]) throw new TRPCError({ code: "NOT_FOUND", message: "客户组或阶段不存在" });
      if (stage[0].stageType !== group[0].primaryBusinessState) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "阶段类型与客户当前主要业务状态不匹配" });
      }
      const latest = await db
        .select({ id: customers.id, stageId: customers.stageId })
        .from(customers)
        .where(eq(customers.customerGroupId, input.groupId))
        .orderBy(desc(customers.visitAt), desc(customers.id))
        .limit(1);
      if (!latest[0]) throw new TRPCError({ code: "NOT_FOUND", message: "客户组暂无拜访记录" });
      if (latest[0].stageId === input.stageId) return { success: true, changed: false };
      db.transaction((tx) => {
        tx.update(customers)
          .set({ stageId: input.stageId, updatedAt: new Date() })
          .where(eq(customers.id, latest[0].id))
          .run();
        tx.insert(customerStageHistory).values({
          customerId: latest[0].id,
          fromStageId: latest[0].stageId,
          toStageId: input.stageId,
          changedBy: ctx.user.id,
          note: input.note ?? null,
        }).run();
      });
      return { success: true, changed: true };
    }),

  setBusinessState: protectedQuery
    .input(z.object({
      groupId: z.number().int(),
      primaryBusinessState: z.enum(["opportunity", "project"]),
      note: z.string().max(500).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      await requireCustomerGroupWrite(ctx.user, input.groupId, "只能修改自己负责的客户组");
      const db = getDb();
      const group = await db.select().from(customerGroups).where(eq(customerGroups.id, input.groupId)).limit(1);
      if (!group[0]) throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
      if (group[0].primaryBusinessState === input.primaryBusinessState) {
        return { success: true, changed: false, stageId: null };
      }
      const targetStages = await db
        .select()
        .from(stages)
        .where(eq(stages.stageType, input.primaryBusinessState))
        .orderBy(asc(stages.order));
      if (!targetStages[0]) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "目标类型尚未配置阶段" });
      const latest = await db
        .select({ id: customers.id, stageId: customers.stageId })
        .from(customers)
        .where(eq(customers.customerGroupId, input.groupId))
        .orderBy(desc(customers.visitAt), desc(customers.id))
        .limit(1);
      db.transaction((tx) => {
        tx.update(customerGroups)
          .set({ primaryBusinessState: input.primaryBusinessState, updatedAt: new Date() })
          .where(eq(customerGroups.id, input.groupId))
          .run();
        if (latest[0]) {
          tx.update(customers)
            .set({ stageId: targetStages[0].id, updatedAt: new Date() })
            .where(eq(customers.id, latest[0].id))
            .run();
        }
        tx.insert(businessStateHistory).values({
          customerGroupId: input.groupId,
          fromState: group[0].primaryBusinessState,
          toState: input.primaryBusinessState,
          fromStageId: latest[0]?.stageId ?? null,
          toStageId: targetStages[0].id,
          changedBy: ctx.user.id,
          note: input.note ?? null,
        }).run();
        if (latest[0]) {
          tx.insert(customerStageHistory).values({
            customerId: latest[0].id,
            fromStageId: latest[0].stageId,
            toStageId: targetStages[0].id,
            changedBy: ctx.user.id,
            note: input.note ?? `切换为${input.primaryBusinessState === "project" ? "项目" : "商机"}`,
          }).run();
        }
      });
      return { success: true, changed: true, stageId: targetStages[0].id };
    }),

  convertToProject: protectedQuery
    .input(z.object({ groupId: z.number().int(), note: z.string().max(500).optional() }))
    .mutation(async ({ input, ctx }) => {
      await requireCustomerGroupWrite(ctx.user, input.groupId, "只能修改自己负责的客户组");
      const db = getDb();
      const group = await db.select().from(customerGroups).where(eq(customerGroups.id, input.groupId)).limit(1);
      if (!group[0]) throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
      if (group[0].primaryBusinessState === "project") return { success: true, changed: false };
      const startStage = await db
        .select()
        .from(stages)
        .where(eq(stages.stageType, "project"))
        .orderBy(asc(stages.order))
        .limit(1);
      if (!startStage[0]) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "项目阶段尚未初始化" });
      const latest = await db
        .select({ id: customers.id, stageId: customers.stageId })
        .from(customers)
        .where(eq(customers.customerGroupId, input.groupId))
        .orderBy(desc(customers.visitAt), desc(customers.id))
        .limit(1);
      db.transaction((tx) => {
        tx.update(customerGroups).set({ primaryBusinessState: "project", updatedAt: new Date() })
          .where(eq(customerGroups.id, input.groupId)).run();
        if (latest[0]) {
          tx.update(customers).set({ stageId: startStage[0].id, updatedAt: new Date() })
            .where(eq(customers.id, latest[0].id)).run();
        }
        tx.insert(businessStateHistory).values({
          customerGroupId: input.groupId,
          fromState: group[0].primaryBusinessState,
          toState: "project",
          fromStageId: latest[0]?.stageId ?? null,
          toStageId: startStage[0].id,
          changedBy: ctx.user.id,
          note: input.note ?? "商机赢单转项目",
        }).run();
        if (latest[0]) {
          tx.insert(customerStageHistory).values({
            customerId: latest[0].id,
            fromStageId: latest[0].stageId,
            toStageId: startStage[0].id,
            changedBy: ctx.user.id,
            note: input.note ?? "商机赢单转项目",
          }).run();
        }
      });
      return { success: true, changed: true, stageId: startStage[0].id };
    }),
});
