import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { weeklyProgress } from "@db/schema";
import { eq, and } from "drizzle-orm";
import { assertUnmaskedContactWrite, createContactPrivacyProjection, projectVisitContacts } from "../application/customer/contactPrivacyProjection";
import {
  withCustomerMutation,
  requireCustomerChildWrite,
  requireCustomerWrite,
} from "../services/customerPolicy";

export const weeklyProgressRouter = createRouter({
  // ── Get progress for a customer in a specific week ──
  getByWeek: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        weekStart: z.string(),
      })
    )
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select()
        .from(weeklyProgress)
        .where(
          and(
            eq(weeklyProgress.customerId, input.customerId),
            eq(weeklyProgress.weekStart, input.weekStart)
          )
        )
        .limit(1);
      return projectVisitContacts(input.customerId, result[0] || null);
    }),

  // ── Get all progress for a week ─────────────────
  listByWeek: protectedQuery
    .input(z.object({ weekStart: z.string() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(weeklyProgress)
        .where(eq(weeklyProgress.weekStart, input.weekStart))
        .orderBy(weeklyProgress.customerId);
      const privacy = createContactPrivacyProjection();
      return rows.map(row => privacy.forVisit(row.customerId, row));
    }),

  // ── Upsert (create or update) progress ──────────
  upsert: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        weekStart: z.string(),
        customerDynamic: z.string().optional(),
        ourAction: z.string().optional(),
        nextPlan: z.string().optional(),
        blockers: z.string().optional(),
        resolution: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerWrite(db, ctx.user, input.customerId, "无权修改该客户的进展");
      const existing = db
        .select()
        .from(weeklyProgress)
        .where(
          and(
            eq(weeklyProgress.customerId, input.customerId),
            eq(weeklyProgress.weekStart, input.weekStart)
          )
        )
        .limit(1).all();

      assertUnmaskedContactWrite(input.customerId, input, existing[0]);

      if (existing.length > 0) {
        // Update
        const updateData: Record<string, unknown> = { updatedAt: new Date() };
        if (input.customerDynamic !== undefined) updateData.customerDynamic = input.customerDynamic;
        if (input.ourAction !== undefined) updateData.ourAction = input.ourAction;
        if (input.nextPlan !== undefined) updateData.nextPlan = input.nextPlan;
        if (input.blockers !== undefined) updateData.blockers = input.blockers;
        if (input.resolution !== undefined) updateData.resolution = input.resolution;

        db
          .update(weeklyProgress)
          .set(updateData)
          .where(eq(weeklyProgress.id, existing[0].id)).run();

        return { success: true, id: existing[0].id, action: "updated" };
      } else {
        // Create
        const result = db.insert(weeklyProgress).values({
          customerId: input.customerId,
          weekStart: input.weekStart,
          customerDynamic: input.customerDynamic || null,
          ourAction: input.ourAction || null,
          nextPlan: input.nextPlan || null,
          blockers: input.blockers || null,
          resolution: input.resolution || null,
        }).returning({ id: weeklyProgress.id }).all();

        return { success: true, id: result[0].id, action: "created" };
      }
    })),

  // ── Delete progress ─────────────────────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerChildWrite(db, ctx.user, weeklyProgress, input.id, "无权删除该客户的进展");
      db.delete(weeklyProgress).where(eq(weeklyProgress.id, input.id)).run();
      return { success: true };
    })),
});
