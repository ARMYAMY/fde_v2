import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { stages, customers } from "@db/schema";
import { eq, sql } from "drizzle-orm";

export const stageRouter = createRouter({
  // ── List all stages (ordered) ───────────────────
  list: protectedQuery.query(async () => {
    const db = getDb();
    return db
      .select()
      .from(stages)
      .orderBy(stages.order);
  }),

  // ── Create stage ────────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        name: z.string().min(1).max(50),
        order: z.number().int(),
        color: z.string().max(20).default("#94a3b8"),
        isDefault: z.boolean().default(false),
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
  funnelStats: protectedQuery.query(async () => {
    const db = getDb();
    const allStages = await db.select().from(stages).orderBy(stages.order);
    const stats = [];
    for (const stage of allStages) {
      const count = await db
        .select({ count: sql<number>`count(*)` })
        .from(customers)
        .where(eq(customers.stageId, stage.id));
      stats.push({
        stageId: stage.id,
        stageName: stage.name,
        stageColor: stage.color,
        order: stage.order,
        customerCount: count[0].count,
      });
    }
    return stats;
  }),
});
