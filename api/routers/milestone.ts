import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { customers, milestones } from "@db/schema";
import { and, eq, desc } from "drizzle-orm";
import {
  requireCustomerChildWrite,
  requireCustomerWrite,
} from "../services/customerPolicy";
import {
  checkDueMilestones,
  closeMilestoneTask,
  reopenMilestoneTask,
  syncMilestoneTaskDetails,
} from "../services/milestoneService";

const MilestoneStatus = z.enum(["upcoming", "in_progress", "done", "overdue"]);

export const milestoneRouter = createRouter({
  // ── List milestones for a customer ──────────────
  listByCustomer: protectedQuery
    .input(z.object({
      customerId: z.number().int().optional(),
      customerGroupId: z.number().int().optional(),
    }).refine((input) => input.customerId != null || input.customerGroupId != null, "必须提供客户或客户组"))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(milestones)
        .where(input.customerGroupId != null
          ? eq(milestones.customerGroupId, input.customerGroupId)
          : eq(milestones.customerId, input.customerId!))
        .orderBy(desc(milestones.date));
      return rows;
    }),

  // ── Create milestone ────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        customerId: z.number().int(),
        customerGroupId: z.number().int().optional(),
        type: z.enum(["milestone", "visit", "deadline"]).default("milestone"),
        title: z.string().min(1).max(200),
        date: z.string(),
        status: MilestoneStatus.default("upcoming"),
        note: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId, "只能修改自己创建的客户的节点");
      let customerGroupId = input.customerGroupId ?? null;
      if (customerGroupId == null) {
        const customer = await db.select({ groupId: customers.customerGroupId })
          .from(customers).where(eq(customers.id, input.customerId)).limit(1);
        customerGroupId = customer[0]?.groupId ?? null;
      }
      const result = await db.insert(milestones).values({
        customerId: input.customerId,
        customerGroupId,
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
        status: MilestoneStatus.optional(),
        note: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, milestones, input.id, "只能修改自己创建的客户的节点");
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = { updatedAt: new Date() };
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.title !== undefined) updateData.title = updates.title;
      if (updates.date !== undefined) updateData.date = updates.date;
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.note !== undefined) updateData.note = updates.note;
      await db.update(milestones).set(updateData).where(eq(milestones.id, id));
      await syncMilestoneTaskDetails(id);
      if (updates.status === "done") await closeMilestoneTask(id, "done");
      else if (updates.status === "upcoming" || updates.status === "in_progress") await reopenMilestoneTask(id);
      else await checkDueMilestones();
      return { success: true };
    }),

  // ── Toggle milestone status (upcoming <-> done) ─
  toggleStatus: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, milestones, input.id, "只能修改自己创建的客户的节点");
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

      if (newStatus === "done") await closeMilestoneTask(input.id, "done");
      else await reopenMilestoneTask(input.id);

      return { success: true, status: newStatus };
    }),

  // ── Delete milestone ────────────────────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, milestones, input.id, "只能删除自己创建的客户的节点");
      await closeMilestoneTask(input.id, "cancelled");
      await db.delete(milestones).where(eq(milestones.id, input.id));
      return { success: true };
    }),

  importTemplate: protectedQuery
    .input(z.object({
      customerId: z.number().int(),
      customerGroupId: z.number().int().optional(),
      template: z.literal("poc_standard").default("poc_standard"),
      startDate: z.string(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId, "只能修改自己创建的客户的节点");
      let groupId = input.customerGroupId ?? null;
      if (groupId == null) {
        const customer = await db.select({ groupId: customers.customerGroupId })
          .from(customers).where(eq(customers.id, input.customerId)).limit(1);
        groupId = customer[0]?.groupId ?? null;
      }
      const start = new Date(`${input.startDate}T00:00:00`);
      if (Number.isNaN(start.getTime())) throw new Error("开始日期无效");
      const definitions = [
        ["POC启动", 0], ["方案评审", 7], ["POC上线", 14], ["POC验收", 21], ["正式上线", 30],
      ] as const;
      let created = 0;
      for (const [title, offset] of definitions) {
        const date = new Date(start);
        date.setDate(date.getDate() + offset);
        const dateText = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
        const existing = await db.select({ id: milestones.id }).from(milestones)
          .where(and(
            groupId != null ? eq(milestones.customerGroupId, groupId) : eq(milestones.customerId, input.customerId),
            eq(milestones.title, title),
          )).limit(1);
        if (existing[0]) continue;
        await db.insert(milestones).values({
          customerId: input.customerId,
          customerGroupId: groupId,
          type: "milestone",
          title,
          date: dateText,
          status: "upcoming",
          note: "POC 标准流程模板",
        });
        created++;
      }
      await checkDueMilestones();
      return { success: true, created };
    }),

  checkDue: protectedQuery.mutation(() => checkDueMilestones()),
});
