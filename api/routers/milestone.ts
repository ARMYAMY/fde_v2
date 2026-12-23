import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { customers, milestones } from "@db/schema";
import { and, eq, desc, inArray } from "drizzle-orm";
import {
  withCustomerMutation,
  customerWriteFlags,
  canEditGroupChild,
  requireGroupChildWrite,
  requireCustomerWrite,
  type CustomerActor,
  type CustomerWriteTransaction,
} from "../services/customerPolicy";
import {
  checkDueMilestones,
  closeMilestoneTask,
  reopenMilestoneTask,
  syncMilestoneTaskDetails,
} from "../services/milestoneService";

const MilestoneStatus = z.enum(["upcoming", "in_progress", "done", "overdue"]);

type MilestoneScope = { customerId: number; customerGroupId: number | null };

/**
 * 里程碑写权限：
 * - 有 customerGroupId 的是客户组级数据，优先按主档负责人判定；
 *   customerId 只记录来源拜访，不再作为授权依据。
 * - 无 customerGroupId 的存量里程碑回退到来源拜访的当前写权限。
 */
function requireMilestoneScopeWrite(
  db: CustomerWriteTransaction,
  actor: CustomerActor,
  scope: MilestoneScope,
  message: string
): void {
  if (scope.customerGroupId != null) {
    requireGroupChildWrite(db, actor, scope.customerGroupId, message);
    return;
  }
  requireCustomerWrite(db, actor, scope.customerId, message);
}

function loadMilestoneScope(db: CustomerWriteTransaction, id: number): MilestoneScope {
  const rows = db
    .select({ customerId: milestones.customerId, customerGroupId: milestones.customerGroupId })
    .from(milestones)
    .where(eq(milestones.id, id))
    .limit(1).all();
  if (!rows[0]) {
    throw new TRPCError({ code: "NOT_FOUND", message: "节点不存在" });
  }
  return { customerId: rows[0].customerId, customerGroupId: rows[0].customerGroupId };
}

/**
 * 写操作前统一解析客户组归属：客户组由服务端从拜访记录派生，
 * 客户端传入的 customerGroupId 仅用于校验，不允许与拜访所属客户组不一致。
 */
function resolveCustomerScope(
  db: CustomerWriteTransaction,
  customerId: number,
  requestedGroupId: number | undefined,
  message: string,
  actor: CustomerActor
): MilestoneScope {
  const rows = db
    .select({ customerGroupId: customers.customerGroupId })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1).all();
  if (!rows[0]) {
    throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  }
  const customerGroupId = rows[0].customerGroupId;
  if (requestedGroupId != null && requestedGroupId !== customerGroupId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "节点所属客户组与拜访不一致" });
  }
  requireMilestoneScopeWrite(db, actor, { customerId, customerGroupId }, message);
  return { customerId, customerGroupId };
}

export const milestoneRouter = createRouter({
  // ── List milestones for a customer ──────────────
  listByCustomer: protectedQuery
    .input(z.object({
      customerId: z.number().int().optional(),
      customerGroupId: z.number().int().optional(),
    }).refine((input) => input.customerId != null || input.customerGroupId != null, "必须提供客户或客户组"))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(milestones)
        .where(input.customerGroupId != null
          ? eq(milestones.customerGroupId, input.customerGroupId)
          : eq(milestones.customerId, input.customerId!))
        .orderBy(desc(milestones.date));

      // 返回逐条 canWrite，保证列表里展示的按钮与实际写权限一致。
      const visitIds = Array.from(new Set(
        rows.filter(row => row.customerGroupId == null).map(row => row.customerId)
      ));
      const visitOwners = visitIds.length > 0
        ? await db
          .select({ id: customers.id, userId: customers.userId, groupId: customers.customerGroupId, name: customers.name })
          .from(customers)
          .where(inArray(customers.id, visitIds))
        : [];
      const canEditVisit = customerWriteFlags(ctx.user);
      const byVisitId = new Map(visitOwners.map(row => [row.id, row]));
      const groupCanWriteCache = new Map<number, boolean>();

      return rows.map(row => {
        let canWrite: boolean;
        if (row.customerGroupId != null) {
          let pending = groupCanWriteCache.get(row.customerGroupId);
          if (pending === undefined) {
            pending = canEditGroupChild(ctx.user, row.customerGroupId);
            groupCanWriteCache.set(row.customerGroupId, pending);
          }
          canWrite = pending;
        } else {
          const visit = byVisitId.get(row.customerId);
          canWrite = !!visit && canEditVisit(visit.groupId, visit.name, visit.userId);
        }
        return { ...row, canWrite };
      });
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
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      const scope = resolveCustomerScope(
        db,
        input.customerId,
        input.customerGroupId,
        "只能修改自己创建的客户或负责的客户组的节点",
        ctx.user
      );
      const result = db.insert(milestones).values({
        customerId: scope.customerId,
        customerGroupId: scope.customerGroupId,
        type: input.type,
        title: input.title,
        date: input.date,
        status: input.status,
        note: input.note || null,
      }).returning({ id: milestones.id }).all();

      return { success: true, id: result[0].id };
    })),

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
      const { id, ...updates } = input;
      withCustomerMutation(db => {
        const scope = loadMilestoneScope(db, input.id);
        requireMilestoneScopeWrite(
          db,
          ctx.user,
          scope,
          "只能修改自己创建的客户或负责的客户组的节点"
        );
        const updateData: Record<string, unknown> = { updatedAt: new Date() };
        if (updates.type !== undefined) updateData.type = updates.type;
        if (updates.title !== undefined) updateData.title = updates.title;
        if (updates.date !== undefined) updateData.date = updates.date;
        if (updates.status !== undefined) updateData.status = updates.status;
        if (updates.note !== undefined) updateData.note = updates.note;
        db.update(milestones).set(updateData).where(eq(milestones.id, id)).run();
      });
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
      const newStatus = withCustomerMutation(db => {
        const scope = loadMilestoneScope(db, input.id);
        requireMilestoneScopeWrite(
          db,
          ctx.user,
          scope,
          "只能修改自己创建的客户或负责的客户组的节点"
        );
        const existing = db
          .select()
          .from(milestones)
          .where(eq(milestones.id, input.id))
          .limit(1).all();

        if (existing.length === 0) {
          throw new Error("节点不存在");
        }

        const newStatus = existing[0].status === "done" ? "upcoming" : "done";
        db
          .update(milestones)
          .set({ status: newStatus, updatedAt: new Date() })
          .where(eq(milestones.id, input.id)).run();
        return newStatus;
      });
      if (newStatus === "done") await closeMilestoneTask(input.id, "done");
      else await reopenMilestoneTask(input.id);

      return { success: true, status: newStatus };
    }),

  // ── Delete milestone ────────────────────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      withCustomerMutation(db => {
        const scope = loadMilestoneScope(db, input.id);
        requireMilestoneScopeWrite(
          db,
          ctx.user,
          scope,
          "只能删除自己创建的客户或负责的客户组的节点"
        );
        db.delete(milestones).where(eq(milestones.id, input.id)).run();
      });
      await closeMilestoneTask(input.id, "cancelled");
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
      const created = withCustomerMutation(db => {
        const scope = resolveCustomerScope(
          db,
          input.customerId,
          input.customerGroupId,
          "只能修改自己创建的客户或负责的客户组的节点",
          ctx.user
        );
        const groupId = scope.customerGroupId;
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
          const existing = db.select({ id: milestones.id }).from(milestones)
            .where(and(
              groupId != null ? eq(milestones.customerGroupId, groupId) : eq(milestones.customerId, input.customerId),
              eq(milestones.title, title),
            )).limit(1).all();
          if (existing[0]) continue;
          db.insert(milestones).values({
            customerId: input.customerId,
            customerGroupId: groupId,
            type: "milestone",
            title,
            date: dateText,
            status: "upcoming",
            note: "POC 标准流程模板",
          }).run();
          created++;
        }
        return created;
      });
      await checkDueMilestones();
      return { success: true, created };
    }),

  checkDue: protectedQuery.mutation(() => checkDueMilestones()),
});
