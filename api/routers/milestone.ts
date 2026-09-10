import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { milestones } from "@db/schema";
import { eq, desc } from "drizzle-orm";

export const milestoneRouter = createRouter({
  // ── List milestones for a customer ──────────────
  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(milestones)
        .where(eq(milestones.customerId, input.customerId))
        .orderBy(desc(milestones.date));
    }),

  // ── Create milestone ────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        type: z.enum(["milestone", "visit", "deadline"]).default("milestone"),
        title: z.string().min(1).max(200),
        date: z.string(),
        status: z.enum(["upcoming", "done", "overdue"]).default("upcoming"),
        note: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const result = await db.insert(milestones).values({
        customerId: input.customerId,
        type: input.type,
        title: input.title,
        date: input.date,
        status: input.status,
        note: input.note || null,
      }).returning({ id: milestones.id });

      return { success: true, id: result[0].id };
    }),

  // ── Update milestone ────────────────────────────
  update: protectedQuery
    .input(
      z.object({
        id: z.number().int(),
        type: z.enum(["milestone", "visit", "deadline"]).optional(),
        title: z.string().min(1).max(200).optional(),
        date: z.string().optional(),
        status: z.enum(["upcoming", "done", "overdue"]).optional(),
        note: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = { updatedAt: new Date() };
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.title !== undefined) updateData.title = updates.title;
      if (updates.date !== undefined) updateData.date = updates.date;
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.note !== undefined) updateData.note = updates.note;
      await db.update(milestones).set(updateData).where(eq(milestones.id, id));
      return { success: true };
    }),

  // ── Toggle milestone status (upcoming <-> done) ─
  toggleStatus: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const existing = await db
        .select()
        .from(milestones)
        .where(eq(milestones.id, input.id))
        .limit(1);

      if (existing.length === 0) {
        throw new Error("节点不存在");
      }

      const newStatus = existing[0].status === "done" ? "upcoming" : "done";
      await db
        .update(milestones)
        .set({ status: newStatus, updatedAt: new Date() })
        .where(eq(milestones.id, input.id));

      return { success: true, status: newStatus };
    }),

  // ── Delete milestone ────────────────────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(milestones).where(eq(milestones.id, input.id));
      return { success: true };
    }),
});
