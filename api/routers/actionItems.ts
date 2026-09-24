import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { actionItems } from "@db/schema";
import { ACTION_ITEM_STATUSES } from "@contracts/visitAnalysis";

function overdueDays(dueDate: string | null): number | null {
  if (!dueDate) return null;
  const due = new Date(dueDate).getTime();
  if (Number.isNaN(due)) return null;
  return Math.floor((Date.now() - due) / 86400000);
}

export const actionItemRouter = createRouter({
  // ── 某客户分组的承诺清单（含派生逾期天数与待确认建议）──
  list: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(actionItems)
        .where(eq(actionItems.customerGroupId, input.customerGroupId))
        .orderBy(desc(actionItems.createdAt));
      return rows.map((r) => ({
        ...r,
        overdueDays: r.status === "open" ? overdueDays(r.dueDate) : null,
      }));
    }),

  // ── 某次拜访的承诺清单 ──
  listByVisit: protectedQuery
    .input(z.object({ visitId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(actionItems)
        .where(eq(actionItems.sourceVisitId, input.visitId))
        .orderBy(desc(actionItems.createdAt));
      return rows.map((r) => ({
        ...r,
        overdueDays: r.status === "open" ? overdueDays(r.dueDate) : null,
      }));
    }),

  // ── 接受 / 驳回 AI 的状态建议（合并 proposed_* → status）──
  confirmProposal: protectedQuery
    .input(z.object({ itemId: z.number().int(), accept: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const rows = await db.select().from(actionItems).where(eq(actionItems.id, input.itemId)).limit(1);
      const item = rows[0];
      if (!item) throw new Error("承诺不存在");
      if (!item.proposedStatus) throw new Error("该承诺没有待确认的 AI 建议");

      if (input.accept) {
        await db
          .update(actionItems)
          .set({
            status: item.proposedStatus,
            statusSource: "human",
            proposedStatus: null,
            proposedEvidence: null,
            confirmedBy: ctx.user.id,
            confirmedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(actionItems.id, input.itemId));
      } else {
        await db
          .update(actionItems)
          .set({
            proposedStatus: null,
            proposedEvidence: null,
            updatedAt: new Date(),
          })
          .where(eq(actionItems.id, input.itemId));
      }
      return { success: true };
    }),

  // ── 人工直接改状态（AI 只提建议，事实由人决定）──
  updateStatus: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        status: z.enum(ACTION_ITEM_STATUSES),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await db
        .update(actionItems)
        .set({
          status: input.status,
          statusSource: "human",
          proposedStatus: null,
          proposedEvidence: null,
          confirmedBy: ctx.user.id,
          confirmedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(actionItems.id, input.itemId));
      return { success: true };
    }),

  // ── 人工修改内容/截止日期 ──
  update: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        content: z.string().optional(),
        dueDate: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const data: Record<string, unknown> = { updatedAt: new Date(), statusSource: "human" };
      if (input.content !== undefined) data.content = input.content;
      if (input.dueDate !== undefined) data.dueDate = input.dueDate;
      await db.update(actionItems).set(data).where(eq(actionItems.id, input.itemId));
      return { success: true };
    }),
});
