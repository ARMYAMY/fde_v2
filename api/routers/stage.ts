import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb, getSqliteClient } from "../queries/connection";
import { stages, customers } from "@db/schema";
import { eq, sql } from "drizzle-orm";

export const stageRouter = createRouter({
  // ── List all stages (ordered) ───────────────────
  list: protectedQuery
    .input(z.object({ stageType: z.enum(["opportunity", "project"]).optional() }).optional())
    .query(async ({ input }) => {
    const db = getDb();
    const rows = await db
      .select()
      .from(stages)
      .orderBy(stages.order);
    return input?.stageType ? rows.filter((stage) => stage.stageType === input.stageType) : rows;
  }),

  // ── Create stage ────────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        name: z.string().min(1).max(50),
        order: z.number().int(),
        color: z.string().max(20).default("#94a3b8"),
        isDefault: z.boolean().default(false),
        stageType: z.enum(["opportunity", "project"]).default("opportunity"),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();

      // If setting as default, unset other defaults
      if (input.isDefault) {
        await db.update(stages).set({ isDefault: 0 }).where(sql`${stages.isDefault} = 1`);
      }

      const result = await db.insert(stages).values({
        name: input.name,
        order: input.order,
        color: input.color,
        isDefault: input.isDefault ? 1 : 0,
        stageType: input.stageType,
      }).returning({ id: stages.id });

      return { success: true, id: result[0].id };
    }),

  // ── Update stage ────────────────────────────────
  update: protectedQuery
    .input(
      z.object({
        id: z.number().int(),
        name: z.string().min(1).max(50).optional(),
        order: z.number().int().optional(),
        color: z.string().max(20).optional(),
        isDefault: z.boolean().optional(),
        stageType: z.enum(["opportunity", "project"]).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.name !== undefined) updateData.name = updates.name;
      if (updates.order !== undefined) updateData.order = updates.order;
      if (updates.color !== undefined) updateData.color = updates.color;
      if (updates.isDefault !== undefined) {
        if (updates.isDefault) {
          await db.update(stages).set({ isDefault: 0 }).where(sql`${stages.isDefault} = 1`);
        }
        updateData.isDefault = updates.isDefault ? 1 : 0;
      }
      if (updates.stageType !== undefined) updateData.stageType = updates.stageType;
      await db.update(stages).set(updateData).where(eq(stages.id, id));
      return { success: true };
    }),

  // ── Delete stage (only if no customers) ─────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      // Check if any customer uses this stage
      const customerCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(customers)
        .where(eq(customers.stageId, input.id));
      if (customerCount[0].count > 0) {
        throw new Error("该阶段下有关联客户，无法删除");
      }
      await db.delete(stages).where(eq(stages.id, input.id));
      return { success: true };
    }),

  // ── Reorder stages ──────────────────────────────
  reorder: protectedQuery
    .input(z.array(z.object({
      id: z.number().int(),
      order: z.number().int(),
    })))
    .mutation(async ({ input }) => {
      const db = getDb();
      for (const item of input) {
        await db.update(stages).set({ order: item.order }).where(eq(stages.id, item.id));
      }
      return { success: true };
    }),

  // ── Get stage funnel stats ──────────────────────
  funnelStats: protectedQuery
    .input(z.object({ stageType: z.enum(["opportunity", "project"]).optional() }).optional())
    .query(({ input }) => {
      const sqlite = getSqliteClient();
      const where = input?.stageType ? "WHERE s.stage_type = ?" : "";
      const params = input?.stageType ? [input.stageType] : [];
      return sqlite.prepare(`
        WITH latest AS (
          SELECT c.customer_group_id, c.stage_id,
                 ROW_NUMBER() OVER (
                   PARTITION BY c.customer_group_id
                   ORDER BY COALESCE(c.visit_at, c.updated_at, c.created_at) DESC, c.id DESC
                 ) AS rn
          FROM customers c
          WHERE c.customer_group_id IS NOT NULL
        )
        SELECT s.id AS stageId, s.name AS stageName, s.color AS stageColor,
               s.\`order\` AS \`order\`, count(latest.customer_group_id) AS customerCount
        FROM stages s
        LEFT JOIN latest ON latest.stage_id = s.id AND latest.rn = 1
        LEFT JOIN customer_groups cg ON cg.id = latest.customer_group_id
        ${where}
          ${input?.stageType ? "AND (cg.primary_business_state = ? OR cg.id IS NULL)" : ""}
        GROUP BY s.id
        ORDER BY s.\`order\`
      `).all(...params, ...(input?.stageType ? [input.stageType] : [])) as Array<{
        stageId: number;
        stageName: string;
        stageColor: string;
        order: number;
        customerCount: number;
      }>;
    }),
});
