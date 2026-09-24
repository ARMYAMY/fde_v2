import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { desc, eq, sql } from "drizzle-orm";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { customerGroups, customers } from "@db/schema";

/** 与迁移脚本一致的客户名规范化 */
function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s　]+/g, "")
    .replace(/[（）]/g, (m) => (m === "（" ? "(" : ")"))
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export const customerGroupRouter = createRouter({
  // ── 全部客户分组（供录入页下拉选择）──
  list: protectedQuery.query(async () => {
    const db = getDb();
    const groups = await db
      .select({
        id: customerGroups.id,
        name: customerGroups.name,
        visitCount: sql<number>`(SELECT COUNT(*) FROM customers WHERE customers.customer_group_id = ${customerGroups.id})`,
        lastVisitAt: sql<number | null>`(SELECT MAX(customers.visit_at) FROM customers WHERE customers.customer_group_id = ${customerGroups.id})`,
      })
      .from(customerGroups)
      .orderBy(desc(customerGroups.updatedAt));
    return groups;
  }),

  // ── 新建分组（重名时返回已有分组，幂等）──
  create: protectedQuery
    .input(z.object({ name: z.string().min(1).max(200) }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const normalized = normalizeName(input.name);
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
      const kw = normalizeName(input.keyword);
      const all = await db
        .select({ id: customerGroups.id, name: customerGroups.name, normalizedName: customerGroups.normalizedName })
        .from(customerGroups);
      return all.filter((g) => g.normalizedName.includes(kw) || kw.includes(g.normalizedName));
    }),

  // ── 改名（编号不变，历史数据不断链，规范化名同步）──
  rename: protectedQuery
    .input(z.object({ id: z.number().int(), name: z.string().min(1).max(200) }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const normalized = normalizeName(input.name);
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
});
