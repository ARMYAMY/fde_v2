import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  customerGroups,
  projectPlanItemEvents,
  projectPlanItems,
  projectTaskRequirementLinks,
  projects,
  requirements,
  users,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import { assertProjectPlanEnabled } from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";
import {
  calculatePhaseProgress,
  calculatePhaseStatus,
  projectPlanSummary,
} from "../services/projectPlan";
import { listProjectMembers, projectScope } from "../repositories/projectRepository";

const StatusSchema = z.enum([
  "not_started",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
]);
const PrioritySchema = z.enum(["high", "medium", "low"]);
const DateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();

const taskFields = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable().optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
  priority: PrioritySchema.default("medium"),
  plannedStartDate: DateSchema,
  plannedEndDate: DateSchema,
  estimatedDays: z.number().int().min(0).max(999).nullable().optional(),
  expectedOutcome: z.string().trim().max(5000).nullable().optional(),
  dependencyNote: z.string().trim().max(5000).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  requirementIds: z.array(z.number().int().positive()).max(50).default([]),
});

function dateToday() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function itemSnapshot(row: typeof projectPlanItems.$inferSelect) {
  return {
    code: row.code,
    title: row.title,
    itemType: row.itemType,
    parentId: row.parentId,
    ownerUserId: row.ownerUserId,
    priority: row.priority,
    status: row.status,
    progress: row.progress,
    plannedStartDate: row.plannedStartDate,
    plannedEndDate: row.plannedEndDate,
    expectedOutcome: row.expectedOutcome,
    actualOutcome: row.actualOutcome,
    blockerNote: row.blockerNote,
  };
}

function nextCode(
  tx: Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0],
  projectId: number,
  itemType: "phase" | "task"
) {
  const prefix = itemType === "phase" ? "PHASE-" : "TASK-";
  const latest = tx
    .select({ code: projectPlanItems.code })
    .from(projectPlanItems)
    .where(
      and(
        eq(projectPlanItems.projectId, projectId),
        eq(projectPlanItems.itemType, itemType)
      )
    )
    .orderBy(desc(projectPlanItems.code))
    .limit(1)
    .get();
  const n = latest
    ? Number.parseInt(latest.code.slice(prefix.length), 10) + 1
    : 1;
  return `${prefix}${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

async function assertProjectAssignee(
  projectId: number,
  userId: number | null | undefined
) {
  if (!userId) return;
  const members = await listProjectMembers(projectId);
  if (!members.some(member => member.userId === userId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "任务只能分配给当前项目成员",
    });
  }
}

async function loadItem(
  user: { id: number; role: string },
  itemId: number,
  mode: "read" | "edit" | "manage" = "read"
) {
  const rows = await database()
    .select()
    .from(projectPlanItems)
    .where(eq(projectPlanItems.id, itemId))
    .limit(1);
  if (!rows[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "计划项不存在" });
  const access = await requireProjectAccess(
    projectActor(user),
    rows[0].projectId,
    mode
  );
  return { item: rows[0], access };
}

function assertProjectVersion(actual: number, expected: number) {
  if (actual !== expected)
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目计划已更新，请刷新后重试",
    });
}

export const projectPlanRouter = createRouter({
  list: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const [rows, linkRows, members] = await Promise.all([
        database()
          .select({
            item: projectPlanItems,
            ownerName: sql<
              string | null
            >`coalesce(${users.displayName}, ${users.username})`,
          })
          .from(projectPlanItems)
          .leftJoin(users, eq(users.id, projectPlanItems.ownerUserId))
          .where(eq(projectPlanItems.projectId, input.projectId))
          .orderBy(asc(projectPlanItems.sortOrder), asc(projectPlanItems.id)),
        database()
          .select({
            taskId: projectTaskRequirementLinks.taskId,
            id: requirements.id,
            code: requirements.code,
            title: requirements.title,
            status: requirements.status,
          })
          .from(projectTaskRequirementLinks)
          .innerJoin(
            requirements,
            eq(requirements.id, projectTaskRequirementLinks.requirementId)
          )
          .where(eq(projectTaskRequirementLinks.projectId, input.projectId))
          .orderBy(asc(requirements.code)),
        listProjectMembers(input.projectId),
      ]);
      const requirementsByTask = new Map<number, typeof linkRows>();
      for (const link of linkRows)
        requirementsByTask.set(link.taskId, [
          ...(requirementsByTask.get(link.taskId) ?? []),
          link,
        ]);
      const enriched = rows.map(row => ({
        ...row.item,
        ownerName: row.ownerName,
        requirements: requirementsByTask.get(row.item.id) ?? [],
      }));
      const tasksByPhase = new Map<number, typeof enriched>();
      for (const task of enriched.filter(
        item => item.itemType === "task" && item.parentId
      )) {
        tasksByPhase.set(task.parentId!, [
          ...(tasksByPhase.get(task.parentId!) ?? []),
          task,
        ]);
      }
      const phases = enriched
        .filter(item => item.itemType === "phase")
        .map(phase => {
          const tasks = tasksByPhase.get(phase.id) ?? [];
          return {
            ...phase,
            progress: calculatePhaseProgress(tasks),
            status: calculatePhaseStatus(tasks, phase.status),
            tasks,
          };
        });
      const unassignedTasks = enriched.filter(
        item => item.itemType === "task" && !item.parentId
      );
      const summary = projectPlanSummary(
        [
          ...phases,
          ...(unassignedTasks.length
            ? [
                {
                  title: "未分阶段",
                  status: "in_progress",
                  tasks: unassignedTasks,
                },
              ]
            : []),
        ],
        dateToday()
      );
      return { phases, unassignedTasks, summary, members };
    }),

  createPhase: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().max(5000).nullable().optional(),
        plannedStartDate: DateSchema,
        plannedEndDate: DateSchema,
        expectedOutcome: z.string().trim().max(5000).nullable().optional(),
        notes: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      assertProjectVersion(
        access.project.version,
        input.expectedProjectVersion
      );
      return database().transaction(tx => {
        const maxOrder =
          tx
            .select({
              value: sql<number>`coalesce(max(${projectPlanItems.sortOrder}), 0)`,
            })
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.projectId, input.projectId),
                isNull(projectPlanItems.parentId)
              )
            )
            .get()?.value ?? 0;
        const created = tx
          .insert(projectPlanItems)
          .values({
            projectId: input.projectId,
            itemType: "phase",
            code: nextCode(tx, input.projectId, "phase"),
            title: input.title,
            description: input.description ?? null,
            plannedStartDate: input.plannedStartDate ?? null,
            plannedEndDate: input.plannedEndDate ?? null,
            expectedOutcome: input.expectedOutcome ?? null,
            notes: input.notes ?? null,
            sortOrder: maxOrder + 10,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: created.id,
            eventType: "created",
            newValueJson: itemSnapshot(created),
            createdBy: ctx.user.id,
          })
          .run();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: created.id,
          action: "project_plan.phase_created",
          eventType: "project_state",
          title: `新增项目阶段：${created.title}`,
          uniqueKey: `project_plan:${created.id}:v0`,
          afterJson: itemSnapshot(created),
        });
        return created;
      });
    }),

  createTasks: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        phaseId: z.number().int().positive().nullable().optional(),
        expectedProjectVersion: z.number().int().nonnegative(),
        tasks: z.array(taskFields).min(1).max(20),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      assertProjectVersion(
        access.project.version,
        input.expectedProjectVersion
      );
      if (input.phaseId) {
        const phase = await database()
          .select()
          .from(projectPlanItems)
          .where(
            and(
              eq(projectPlanItems.id, input.phaseId),
              eq(projectPlanItems.projectId, input.projectId),
              eq(projectPlanItems.itemType, "phase")
            )
          )
          .limit(1);
        if (!phase[0])
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "所选阶段不存在",
          });
      }
      const canAssign =
        ctx.user.role === "admin" || access.project.ownerUserId === ctx.user.id;
      if (!canAssign && input.tasks.some(task => task.ownerUserId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "只有项目负责人或管理员可以分配任务",
        });
      }
      for (const task of input.tasks)
        await assertProjectAssignee(input.projectId, task.ownerUserId);
      const requirementIds = [
        ...new Set(input.tasks.flatMap(task => task.requirementIds)),
      ];
      if (requirementIds.length) {
        const found = await database()
          .select({ id: requirements.id, status: requirements.status })
          .from(requirements)
          .where(
            and(
              eq(requirements.projectId, input.projectId),
              inArray(requirements.id, requirementIds)
            )
          );
        if (found.length !== requirementIds.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分需求不存在或不属于当前项目",
          });
        if (found.some(item => ["proposed", "rejected"].includes(item.status)))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "只有已确认或执行中的需求可以拆分任务",
          });
      }
      return database().transaction(tx => {
        const maxOrder =
          tx
            .select({
              value: sql<number>`coalesce(max(${projectPlanItems.sortOrder}), 0)`,
            })
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.projectId, input.projectId),
                input.phaseId
                  ? eq(projectPlanItems.parentId, input.phaseId)
                  : isNull(projectPlanItems.parentId)
              )
            )
            .get()?.value ?? 0;
        const created = input.tasks.map((task, index) => {
          const row = tx
            .insert(projectPlanItems)
            .values({
              projectId: input.projectId,
              parentId: input.phaseId ?? null,
              itemType: "task",
              code: nextCode(tx, input.projectId, "task"),
              title: task.title,
              description: task.description ?? null,
              ownerUserId: task.ownerUserId ?? null,
              assignedBy: task.ownerUserId ? ctx.user.id : null,
              assignedAt: task.ownerUserId ? new Date() : null,
              priority: task.priority,
              plannedStartDate: task.plannedStartDate ?? null,
              plannedEndDate: task.plannedEndDate ?? null,
              estimatedDays: task.estimatedDays ?? null,
              expectedOutcome: task.expectedOutcome ?? null,
              dependencyNote: task.dependencyNote ?? null,
              notes: task.notes ?? null,
              sortOrder: maxOrder + (index + 1) * 10,
              createdBy: ctx.user.id,
            })
            .returning()
            .get();
          for (const requirementId of task.requirementIds)
            tx.insert(projectTaskRequirementLinks)
              .values({
                projectId: input.projectId,
                taskId: row.id,
                requirementId,
                createdBy: ctx.user.id,
              })
              .run();
          tx.insert(projectPlanItemEvents)
            .values({
              itemId: row.id,
              eventType: "created",
              newValueJson: itemSnapshot(row),
              createdBy: ctx.user.id,
            })
            .run();
          return row;
        });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: created[0].id,
          action: "project_plan.tasks_created",
          eventType: "project_state",
          title:
            created.length === 1
              ? `新增项目任务：${created[0].title}`
              : `新增${created.length}项项目任务`,
          summary: input.phaseId ? "任务已加入项目阶段" : "任务暂未分配阶段",
          uniqueKey: `project_plan:tasks:${created.map(item => item.id).join("-")}:created`,
          metadata: { taskCount: created.length },
          afterJson: { ids: created.map(item => item.id) },
        });
        return created;
      });
    }),

  updateItem: protectedQuery
    .input(
      z.object({
        itemId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().trim().max(5000).nullable().optional(),
        priority: PrioritySchema.optional(),
        plannedStartDate: DateSchema,
        plannedEndDate: DateSchema,
        estimatedDays: z.number().int().min(0).max(999).nullable().optional(),
        expectedOutcome: z.string().trim().max(5000).nullable().optional(),
        actualOutcome: z.string().trim().max(5000).nullable().optional(),
        dependencyNote: z.string().trim().max(5000).nullable().optional(),
        notes: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.itemId, "edit");
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      const {
        itemId: _itemId,
        expectedVersion: _expectedVersion,
        expectedProjectVersion: _expectedProjectVersion,
        ...fields
      } = input;
      return database().transaction(tx => {
        const result = tx
          .update(projectPlanItems)
          .set({
            ...fields,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectPlanItems.id, input.itemId),
              eq(projectPlanItems.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "计划项已被其他人更新",
          });
        const after = {
          ...loaded.item,
          ...fields,
          version: loaded.item.version + 1,
        };
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: loaded.item.id,
            eventType: "updated",
            oldValueJson: itemSnapshot(loaded.item),
            newValueJson: itemSnapshot(after),
            createdBy: ctx.user.id,
          })
          .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: loaded.item.id,
          action: "project_plan.item_updated",
          eventType: "project_state",
          importance: "detail",
          title: `更新计划项：${after.title}`,
          uniqueKey: `project_plan:${loaded.item.id}:v${after.version}`,
          beforeJson: itemSnapshot(loaded.item),
          afterJson: itemSnapshot(after),
        });
        return after;
      });
    }),

  assignTask: protectedQuery
    .input(
      z.object({
        taskId: z.number().int().positive(),
        ownerUserId: z.number().int().positive().nullable(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.taskId, "manage");
      if (loaded.item.itemType !== "task")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有任务可以分配负责人",
        });
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      await assertProjectAssignee(loaded.item.projectId, input.ownerUserId);
      return database().transaction(tx => {
        const now = new Date();
        const result = tx
          .update(projectPlanItems)
          .set({
            ownerUserId: input.ownerUserId,
            assignedBy: input.ownerUserId ? ctx.user.id : null,
            assignedAt: input.ownerUserId ? now : null,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(projectPlanItems.id, loaded.item.id),
              eq(projectPlanItems.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "任务已被其他人更新",
          });
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: loaded.item.id,
            eventType: input.ownerUserId ? "assigned" : "unassigned",
            oldValueJson: { ownerUserId: loaded.item.ownerUserId },
            newValueJson: { ownerUserId: input.ownerUserId },
            createdBy: ctx.user.id,
          })
          .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: loaded.item.id,
          action: "project_plan.task_assigned",
          eventType: "project_state",
          importance: "detail",
          title: `${input.ownerUserId ? "分配" : "取消分配"}任务：${loaded.item.title}`,
          uniqueKey: `project_plan:${loaded.item.id}:assigned:v${loaded.item.version + 1}`,
          beforeJson: { ownerUserId: loaded.item.ownerUserId },
          afterJson: { ownerUserId: input.ownerUserId },
        });
        return { ok: true };
      });
    }),

  moveTask: protectedQuery
    .input(
      z.object({
        taskId: z.number().int().positive(),
        targetPhaseId: z.number().int().positive().nullable(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.taskId, "edit");
      if (loaded.item.itemType !== "task")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有任务可以调整所属阶段",
        });
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      if (input.targetPhaseId) {
        const target = await database()
          .select()
          .from(projectPlanItems)
          .where(
            and(
              eq(projectPlanItems.id, input.targetPhaseId),
              eq(projectPlanItems.projectId, loaded.item.projectId),
              eq(projectPlanItems.itemType, "phase")
            )
          )
          .limit(1);
        if (!target[0])
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "目标阶段不存在或不属于当前项目",
          });
      }
      return database().transaction(tx => {
        const maxOrder =
          tx
            .select({
              value: sql<number>`coalesce(max(${projectPlanItems.sortOrder}), 0)`,
            })
            .from(projectPlanItems)
            .where(
              and(
                eq(projectPlanItems.projectId, loaded.item.projectId),
                input.targetPhaseId
                  ? eq(projectPlanItems.parentId, input.targetPhaseId)
                  : isNull(projectPlanItems.parentId)
              )
            )
            .get()?.value ?? 0;
        const result = tx
          .update(projectPlanItems)
          .set({
            parentId: input.targetPhaseId,
            sortOrder: maxOrder + 10,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectPlanItems.id, loaded.item.id),
              eq(projectPlanItems.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "任务已被其他人更新",
          });
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: loaded.item.id,
            eventType: "moved",
            oldValueJson: { parentId: loaded.item.parentId },
            newValueJson: { parentId: input.targetPhaseId },
            createdBy: ctx.user.id,
          })
          .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: loaded.item.id,
          action: "project_plan.task_moved",
          eventType: "project_state",
          importance: "normal",
          title: `调整任务阶段：${loaded.item.title}`,
          uniqueKey: `project_plan:${loaded.item.id}:moved:v${loaded.item.version + 1}`,
          beforeJson: { parentId: loaded.item.parentId },
          afterJson: { parentId: input.targetPhaseId },
        });
        return { ok: true };
      });
    }),

  changeTaskStatus: protectedQuery
    .input(
      z.object({
        taskId: z.number().int().positive(),
        status: StatusSchema,
        progress: z.number().int().min(0).max(100).optional(),
        blockerNote: z.string().trim().max(5000).nullable().optional(),
        actualOutcome: z.string().trim().max(5000).nullable().optional(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.taskId, "read");
      if (loaded.item.itemType !== "task")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有任务可以更新执行状态",
        });
      const isManager =
        ctx.user.role === "admin" ||
        loaded.access.project.ownerUserId === ctx.user.id;
      if (!isManager && loaded.item.ownerUserId !== ctx.user.id)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "只有任务负责人、项目负责人或管理员可以更新状态",
        });
      if (input.status === "blocked" && !input.blockerNote?.trim())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "标记阻塞时必须填写原因",
        });
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      const now = new Date();
      const progress =
        input.status === "done"
          ? 100
          : input.status === "not_started"
            ? 0
            : (input.progress ?? loaded.item.progress);
      return database().transaction(tx => {
        const siblingTasks = loaded.item.parentId
          ? tx
              .select()
              .from(projectPlanItems)
              .where(
                and(
                  eq(projectPlanItems.parentId, loaded.item.parentId),
                  eq(projectPlanItems.itemType, "task")
                )
              )
              .all()
          : [];
        const phaseBefore = loaded.item.parentId
          ? calculatePhaseStatus(siblingTasks)
          : null;
        const result = tx
          .update(projectPlanItems)
          .set({
            status: input.status,
            progress,
            blockerNote: input.status === "blocked" ? input.blockerNote! : null,
            actualOutcome:
              input.actualOutcome !== undefined
                ? input.actualOutcome
                : loaded.item.actualOutcome,
            actualStartAt:
              input.status === "in_progress" && !loaded.item.actualStartAt
                ? now
                : loaded.item.actualStartAt,
            actualEndAt:
              input.status === "done"
                ? now
                : input.status === "not_started"
                  ? null
                  : loaded.item.actualEndAt,
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(projectPlanItems.id, loaded.item.id),
              eq(projectPlanItems.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "任务状态已变化" });
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: loaded.item.id,
            eventType: "status_changed",
            oldValueJson: {
              status: loaded.item.status,
              progress: loaded.item.progress,
            },
            newValueJson: {
              status: input.status,
              progress,
              blockerNote: input.blockerNote ?? null,
            },
            createdBy: ctx.user.id,
          })
          .run();
        const phaseAfterTasks = siblingTasks.map(task =>
          task.id === loaded.item.id
            ? { ...task, status: input.status, progress }
            : task
        );
        const phaseAfter = loaded.item.parentId
          ? calculatePhaseStatus(phaseAfterTasks)
          : null;
        const phase = loaded.item.parentId
          ? tx
              .select()
              .from(projectPlanItems)
              .where(eq(projectPlanItems.id, loaded.item.parentId))
              .limit(1)
              .get()
          : null;
        const phaseChanged = !!phase && phaseBefore !== phaseAfter;
        const keyStatus =
          phaseChanged ||
          ["blocked", "done", "cancelled"].includes(input.status);
        const title =
          phaseChanged && phaseAfter === "done"
            ? `完成项目阶段：${phase!.title}`
            : phaseChanged && phaseAfter === "in_progress"
              ? `开始项目阶段：${phase!.title}`
              : input.status === "blocked"
                ? `任务发生阻塞：${loaded.item.title}`
                : input.status === "done"
                  ? `完成项目任务：${loaded.item.title}`
                  : `任务状态更新：${loaded.item.title}`;
        const summary =
          phaseChanged && phase
            ? `阶段进度 ${calculatePhaseProgress(phaseAfterTasks)}%`
            : (input.blockerNote ?? null);
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "project_plan_item",
          entityId: loaded.item.id,
          action: "project_plan.task_status_changed",
          eventType: "project_state",
          importance: keyStatus ? "key" : "normal",
          title,
          summary,
          uniqueKey: `project_plan:${loaded.item.id}:status:${input.status}:v${loaded.item.version + 1}`,
          metadata: phase
            ? {
                phaseId: phase.id,
                phaseStatus: phaseAfter,
                phaseProgress: calculatePhaseProgress(phaseAfterTasks),
              }
            : null,
          beforeJson: {
            status: loaded.item.status,
            progress: loaded.item.progress,
          },
          afterJson: { status: input.status, progress },
        });
        return { ok: true };
      });
    }),

  linkRequirement: protectedQuery
    .input(
      z.object({
        taskId: z.number().int().positive(),
        requirementId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.taskId, "edit");
      if (loaded.item.itemType !== "task")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有任务可以关联需求",
        });
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      const req = await database()
        .select()
        .from(requirements)
        .where(
          and(
            eq(requirements.id, input.requirementId),
            eq(requirements.projectId, loaded.item.projectId)
          )
        )
        .limit(1);
      if (!req[0])
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "需求不存在或不属于当前项目",
        });
      if (["proposed", "rejected"].includes(req[0].status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只能关联已确认或执行中的需求",
        });
      return database().transaction(tx => {
        const inserted = tx
          .insert(projectTaskRequirementLinks)
          .values({
            projectId: loaded.item.projectId,
            taskId: loaded.item.id,
            requirementId: req[0].id,
            createdBy: ctx.user.id,
          })
          .onConflictDoNothing()
          .run();
        if (inserted.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "project_plan_item",
            entityId: loaded.item.id,
            action: "project_plan.requirement_linked",
            eventType: "project_state",
            importance: "detail",
            title: `任务关联需求：${loaded.item.code}`,
            summary: `${req[0].code} ${req[0].title}`,
            uniqueKey: `project_plan:${loaded.item.id}:requirement:${req[0].id}`,
          });
        return { linked: inserted.changes === 1 };
      });
    }),

  unlinkRequirement: protectedQuery
    .input(
      z.object({
        taskId: z.number().int().positive(),
        requirementId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const loaded = await loadItem(ctx.user, input.taskId, "edit");
      if (loaded.item.itemType !== "task")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有任务可以解除需求关联",
        });
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      return database().transaction(tx => {
        const result = tx
          .delete(projectTaskRequirementLinks)
          .where(
            and(
              eq(projectTaskRequirementLinks.taskId, input.taskId),
              eq(projectTaskRequirementLinks.requirementId, input.requirementId)
            )
          )
          .run();
        if (result.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "project_plan_item",
            entityId: loaded.item.id,
            action: "project_plan.requirement_unlinked",
            eventType: "project_state",
            importance: "detail",
            title: `任务解除需求关联：${loaded.item.title}`,
            uniqueKey: `project_plan:${loaded.item.id}:requirement:${input.requirementId}:removed:v${loaded.item.version}`,
          });
        return { unlinked: result.changes === 1 };
      });
    }),

  myTasks: protectedQuery
    .input(
      z
        .object({
          statuses: z.array(StatusSchema).max(5).optional(),
          assignedByMe: z.boolean().default(false),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      assertProjectPlanEnabled();
      const filters = [
        eq(projectPlanItems.itemType, "task"),
        input?.assignedByMe
          ? eq(projectPlanItems.assignedBy, ctx.user.id)
          : eq(projectPlanItems.ownerUserId, ctx.user.id),
      ];
      const scope = projectScope(projectActor(ctx.user));
      if (scope) filters.push(scope);
      if (input?.statuses?.length)
        filters.push(inArray(projectPlanItems.status, input.statuses));
      const rows = await database()
        .select({
          item: projectPlanItems,
          projectName: projects.name,
          projectVersion: projects.version,
          customerName: customerGroups.name,
        })
        .from(projectPlanItems)
        .innerJoin(projects, eq(projects.id, projectPlanItems.projectId))
        .innerJoin(
          customerGroups,
          eq(customerGroups.id, projects.customerGroupId)
        )
        .where(and(...filters))
        .orderBy(
          asc(sql`${projectPlanItems.plannedEndDate} IS NULL`),
          asc(projectPlanItems.plannedEndDate),
          desc(projectPlanItems.id)
        );
      return rows.map(row => ({
        ...row.item,
        projectName: row.projectName,
        projectVersion: row.projectVersion,
        customerName: row.customerName,
        overdue:
          !!row.item.plannedEndDate &&
          row.item.plannedEndDate < dateToday() &&
          !["done", "cancelled"].includes(row.item.status),
      }));
    }),

  eventHistory: protectedQuery
    .input(z.object({ itemId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      await loadItem(ctx.user, input.itemId, "read");
      return database()
        .select({
          event: projectPlanItemEvents,
          actorName: sql<string>`coalesce(${users.displayName}, ${users.username})`,
        })
        .from(projectPlanItemEvents)
        .innerJoin(users, eq(users.id, projectPlanItemEvents.createdBy))
        .where(eq(projectPlanItemEvents.itemId, input.itemId))
        .orderBy(desc(projectPlanItemEvents.id));
    }),
});
