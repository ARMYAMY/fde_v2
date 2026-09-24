import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import {
  actionItemEvents,
  actionItems,
  customerGroups,
  groupRoleAssignments,
  users,
} from "@db/schema";
import { ACTION_ITEM_STATUSES } from "@contracts/visitAnalysis";
import {
  canManageTask,
  completedAtForStatus,
  taskOverdueDays,
} from "../services/actionItemPolicy";

const PrioritySchema = z.enum(["high", "medium", "normal"]);
const GroupRoleSchema = z.enum(["sales", "technical", "project_manager"]);
type ActionItemRow = typeof actionItems.$inferSelect;

async function getItemOrThrow(id: number): Promise<ActionItemRow> {
  const db = getDb();
  const rows = await db.select().from(actionItems).where(eq(actionItems.id, id)).limit(1);
  if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "任务不存在" });
  return rows[0];
}

function assertManagePermission(actor: { id: number; role: string }, item: ActionItemRow) {
  if (!canManageTask(actor, item)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有负责人、指派人、创建人或管理员可以修改该任务" });
  }
}

function assertVersion(changes: number, expectedVersion: number) {
  if (changes !== 1) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `任务已被其他人更新，请刷新后重试（当前页面版本 ${expectedVersion}）`,
    });
  }
}

async function enrichItems(rows: ActionItemRow[]) {
  const db = getDb();
  const [allUsers, allGroups] = await Promise.all([
    db
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(users),
    db.select({ id: customerGroups.id, name: customerGroups.name }).from(customerGroups),
  ]);
  const userMap = new Map(allUsers.map((user) => [user.id, user]));
  const groupMap = new Map(allGroups.map((group) => [group.id, group.name]));
  return rows.map((row) => ({
    ...row,
    overdueDays: taskOverdueDays(row.dueDate, row.status),
    customerGroupName: groupMap.get(row.customerGroupId) ?? "未知客户",
    assigneeName: row.assigneeUserId
      ? userMap.get(row.assigneeUserId)?.displayName || userMap.get(row.assigneeUserId)?.username || "未知用户"
      : null,
    assignedByName: row.assignedBy
      ? userMap.get(row.assignedBy)?.displayName || userMap.get(row.assignedBy)?.username || "未知用户"
      : null,
  }));
}

export const actionItemRouter = createRouter({
  listAssignableUsers: protectedQuery.query(async () => {
    const db = getDb();
    return db
      .select({ id: users.id, username: users.username, displayName: users.displayName, role: users.role })
      .from(users)
      .where(eq(users.status, "approved"))
      .orderBy(users.id);
  }),

  list: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(actionItems)
        .where(eq(actionItems.customerGroupId, input.customerGroupId))
        .orderBy(desc(actionItems.createdAt));
      return enrichItems(rows);
    }),

  listByVisit: protectedQuery
    .input(z.object({ visitId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db
        .select()
        .from(actionItems)
        .where(eq(actionItems.sourceVisitId, input.visitId))
        .orderBy(desc(actionItems.createdAt));
      return enrichItems(rows);
    }),

  listMyTasks: protectedQuery
    .input(
      z
        .object({
          status: z.enum(ACTION_ITEM_STATUSES).optional(),
          filter: z.enum(["mine", "assigned_by_me"]).default("mine"),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const filter = input?.filter ?? "mine";
      const rows = await db
        .select()
        .from(actionItems)
        .where(
          filter === "mine"
            ? eq(actionItems.assigneeUserId, ctx.user.id)
            : eq(actionItems.assignedBy, ctx.user.id)
        );
      const filtered = input?.status ? rows.filter((row) => row.status === input.status) : rows;
      const enriched = await enrichItems(filtered);
      return enriched.sort((a, b) => {
        if (a.overdueDays != null && b.overdueDays == null) return -1;
        if (a.overdueDays == null && b.overdueDays != null) return 1;
        if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate) return -1;
        if (b.dueDate) return 1;
        return b.id - a.id;
      });
    }),

  myStats: protectedQuery.query(async ({ ctx }) => {
    const db = getDb();
    const rows = await db.select().from(actionItems).where(eq(actionItems.assigneeUserId, ctx.user.id));
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
    return {
      totalOpen: rows.filter((row) => row.status === "open" || row.status === "in_progress").length,
      overdueCount: rows.filter((row) => taskOverdueDays(row.dueDate, row.status) != null).length,
      dueTodayCount: rows.filter(
        (row) => row.dueDate === today && (row.status === "open" || row.status === "in_progress")
      ).length,
      highPriorityCount: rows.filter(
        (row) => row.priority === "high" && (row.status === "open" || row.status === "in_progress")
      ).length,
    };
  }),

  assign: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        assigneeUserId: z.number().int(),
        expectedVersion: z.number().int().nonnegative(),
        dueDate: z.string().nullable().optional(),
        priority: PrioritySchema.optional(),
        notes: z.string().max(1000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const item = await getItemOrThrow(input.itemId);
      assertManagePermission(ctx.user, item);
      const assignee = await db
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, input.assigneeUserId))
        .limit(1);
      if (!assignee[0] || assignee[0].status !== "approved") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "负责人不是可用的已审批用户" });
      }

      const now = new Date();
      const next = {
        assigneeUserId: input.assigneeUserId,
        assignedBy: ctx.user.id,
        assignedAt: now,
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        updatedAt: now,
        version: sql`${actionItems.version} + 1`,
      };

      db.transaction((tx) => {
        const result = tx
          .update(actionItems)
          .set(next)
          .where(and(eq(actionItems.id, item.id), eq(actionItems.version, input.expectedVersion)))
          .run();
        assertVersion(result.changes, input.expectedVersion);
        tx.insert(actionItemEvents)
          .values({
            actionItemId: item.id,
            eventType: item.assigneeUserId ? "reassigned" : "assigned",
            oldValueJson: {
              assigneeUserId: item.assigneeUserId,
              dueDate: item.dueDate,
              priority: item.priority,
              notes: item.notes,
            },
            newValueJson: {
              assigneeUserId: input.assigneeUserId,
              dueDate: input.dueDate !== undefined ? input.dueDate : item.dueDate,
              priority: input.priority ?? item.priority,
              notes: input.notes !== undefined ? input.notes : item.notes,
            },
            createdBy: ctx.user.id,
          })
          .run();
      });
      return { success: true };
    }),

  acceptAssignmentProposal: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const item = await getItemOrThrow(input.itemId);
      assertManagePermission(ctx.user, item);
      if (!item.proposedAssigneeRole || !item.proposedPriority) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "该任务没有可采用的AI分配建议" });
      }
      const mappedRole = item.proposedAssigneeRole === "customer_owner" ? "sales" : item.proposedAssigneeRole;
      const assignments = await db
        .select()
        .from(groupRoleAssignments)
        .where(
          and(
            eq(groupRoleAssignments.customerGroupId, item.customerGroupId),
            eq(groupRoleAssignments.role, mappedRole)
          )
        )
        .limit(1);
      const assignment = assignments[0];
      if (!assignment) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `客户尚未配置${mappedRole}角色负责人，请先设置角色映射`,
        });
      }

      db.transaction((tx) => {
        const result = tx
          .update(actionItems)
          .set({
            assigneeUserId: assignment.userId,
            assignedBy: ctx.user.id,
            assignedAt: new Date(),
            priority: item.proposedPriority!,
            proposedAssigneeRole: null,
            proposedPriority: null,
            assignmentProposalReason: null,
            updatedAt: new Date(),
            version: sql`${actionItems.version} + 1`,
          })
          .where(and(eq(actionItems.id, item.id), eq(actionItems.version, input.expectedVersion)))
          .run();
        assertVersion(result.changes, input.expectedVersion);
        tx.insert(actionItemEvents)
          .values({
            actionItemId: item.id,
            eventType: "ai_assignment_accepted",
            oldValueJson: {
              assigneeUserId: item.assigneeUserId,
              priority: item.priority,
            },
            newValueJson: {
              assigneeUserId: assignment.userId,
              priority: item.proposedPriority,
              suggestedRole: item.proposedAssigneeRole,
              reason: item.assignmentProposalReason,
            },
            createdBy: ctx.user.id,
          })
          .run();
      });
      return { success: true };
    }),

  confirmProposal: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        accept: z.boolean(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const item = await getItemOrThrow(input.itemId);
      assertManagePermission(ctx.user, item);
      if (!item.proposedStatus) throw new Error("该任务没有待确认的AI状态建议");
      const proposedStatus = item.proposedStatus;

      db.transaction((tx) => {
        const result = tx
          .update(actionItems)
          .set(
            input.accept
              ? {
                  status: proposedStatus,
                  statusSource: "human",
                  proposedStatus: null,
                  proposedEvidence: null,
                  confirmedBy: ctx.user.id,
                  confirmedAt: new Date(),
                  completedAt: proposedStatus === "done" ? new Date() : null,
                  updatedAt: new Date(),
                  version: sql`${actionItems.version} + 1`,
                }
              : {
                  proposedStatus: null,
                  proposedEvidence: null,
                  updatedAt: new Date(),
                  version: sql`${actionItems.version} + 1`,
                }
          )
          .where(and(eq(actionItems.id, item.id), eq(actionItems.version, input.expectedVersion)))
          .run();
        assertVersion(result.changes, input.expectedVersion);
        tx.insert(actionItemEvents)
          .values({
            actionItemId: item.id,
            eventType: input.accept ? "ai_status_accepted" : "ai_status_rejected",
            oldValueJson: { status: item.status, proposedStatus: item.proposedStatus },
            newValueJson: { status: input.accept ? proposedStatus : item.status },
            createdBy: ctx.user.id,
          })
          .run();
      });
      return { success: true };
    }),

  updateStatus: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        status: z.enum(ACTION_ITEM_STATUSES),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const item = await getItemOrThrow(input.itemId);
      assertManagePermission(ctx.user, item);
      db.transaction((tx) => {
        const result = tx
          .update(actionItems)
          .set({
            status: input.status,
            statusSource: "human",
            proposedStatus: null,
            proposedEvidence: null,
            confirmedBy: ctx.user.id,
            confirmedAt: new Date(),
            completedAt: completedAtForStatus(input.status),
            updatedAt: new Date(),
            version: sql`${actionItems.version} + 1`,
          })
          .where(and(eq(actionItems.id, item.id), eq(actionItems.version, input.expectedVersion)))
          .run();
        assertVersion(result.changes, input.expectedVersion);
        tx.insert(actionItemEvents)
          .values({
            actionItemId: item.id,
            eventType: "status_changed",
            oldValueJson: { status: item.status },
            newValueJson: { status: input.status },
            createdBy: ctx.user.id,
          })
          .run();
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        itemId: z.number().int(),
        expectedVersion: z.number().int().nonnegative(),
        content: z.string().min(1).max(1000).optional(),
        dueDate: z.string().nullable().optional(),
        priority: PrioritySchema.optional(),
        notes: z.string().max(1000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const item = await getItemOrThrow(input.itemId);
      assertManagePermission(ctx.user, item);
      const data: Record<string, unknown> = {
        updatedAt: new Date(),
        statusSource: "human",
        version: sql`${actionItems.version} + 1`,
      };
      if (input.content !== undefined) data.content = input.content;
      if (input.dueDate !== undefined) data.dueDate = input.dueDate;
      if (input.priority !== undefined) data.priority = input.priority;
      if (input.notes !== undefined) data.notes = input.notes;

      db.transaction((tx) => {
        const result = tx
          .update(actionItems)
          .set(data)
          .where(and(eq(actionItems.id, item.id), eq(actionItems.version, input.expectedVersion)))
          .run();
        assertVersion(result.changes, input.expectedVersion);
        tx.insert(actionItemEvents)
          .values({
            actionItemId: item.id,
            eventType: "details_changed",
            oldValueJson: {
              content: item.content,
              dueDate: item.dueDate,
              priority: item.priority,
              notes: item.notes,
            },
            newValueJson: {
              content: input.content ?? item.content,
              dueDate: input.dueDate !== undefined ? input.dueDate : item.dueDate,
              priority: input.priority ?? item.priority,
              notes: input.notes !== undefined ? input.notes : item.notes,
            },
            createdBy: ctx.user.id,
          })
          .run();
      });
      return { success: true };
    }),

  eventHistory: protectedQuery
    .input(z.object({ itemId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const events = await db
        .select()
        .from(actionItemEvents)
        .where(eq(actionItemEvents.actionItemId, input.itemId))
        .orderBy(desc(actionItemEvents.createdAt));
      const people = await db
        .select({ id: users.id, username: users.username, displayName: users.displayName })
        .from(users);
      const userMap = new Map(people.map((user) => [user.id, user]));
      return events.map((event) => ({
        ...event,
        createdByName:
          userMap.get(event.createdBy)?.displayName ||
          userMap.get(event.createdBy)?.username ||
          "未知用户",
      }));
    }),

  listGroupRoles: protectedQuery
    .input(z.object({ customerGroupId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const assignments = await db
        .select()
        .from(groupRoleAssignments)
        .where(eq(groupRoleAssignments.customerGroupId, input.customerGroupId));
      const people = await db
        .select({ id: users.id, username: users.username, displayName: users.displayName })
        .from(users);
      const userMap = new Map(people.map((user) => [user.id, user]));
      return assignments.map((assignment) => ({
        ...assignment,
        userName:
          userMap.get(assignment.userId)?.displayName ||
          userMap.get(assignment.userId)?.username ||
          "未知用户",
      }));
    }),

  setGroupRole: adminQuery
    .input(
      z.object({
        customerGroupId: z.number().int(),
        role: GroupRoleSchema,
        userId: z.number().int(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const person = await db
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, input.userId))
        .limit(1);
      if (!person[0] || person[0].status !== "approved") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "角色只能映射到已审批用户" });
      }
      await db
        .insert(groupRoleAssignments)
        .values({
          customerGroupId: input.customerGroupId,
          role: input.role,
          userId: input.userId,
          updatedBy: ctx.user.id,
        })
        .onConflictDoUpdate({
          target: [groupRoleAssignments.customerGroupId, groupRoleAssignments.role],
          set: { userId: input.userId, updatedBy: ctx.user.id, updatedAt: new Date() },
        });
      return { success: true };
    }),
});
