import { assertTaskTitleApproved } from "../application/project/taskTitles";
import { REQUIREMENT_STAGES } from "@contracts/requirementStage";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, like, sql } from "drizzle-orm";
import { z } from "zod";
import {
  evidenceLinks,
  projectPlanItems,
  projectTaskRequirementLinks,
  requirementRevisions,
  requirements,
  sourceDocuments,
  users,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import {
  assertProjectMemoryWriteEnabled,
  assertProjectPlanEnabled,
  assertProjectSpaceEnabled,
} from "../services/featureFlags";
import {
  database,
  activityBatchKey,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";
import { listProjectMembers } from "../repositories/projectRepository";
import { beginTaskOperation, replayTasks, assertTaskAssignee } from "../application/project/taskOperations";
import { recordCreatedTask } from "../application/project/taskRequirements";
import { prepareTaskPeople } from "../application/project/taskPeople";
import { requirementDeletionProcedures } from "./requirementDeletion";
import { duplicateRequirementCodes } from "../../domain/project/requirementTitles";

const fields = z.object({
  title: z.string().trim().min(1).max(200),
  customerStatement: z.string().trim().max(5000).nullable().optional(),
  businessValue: z.string().trim().max(5000).nullable().optional(),
  priority: z.enum(["high", "medium", "low"]),
  ownerUserId: z.number().int().positive().nullable().optional(),
});

function projectDuplicateTitleCodes(
  reader: Pick<ReturnType<typeof database>, "select">,
  projectId: number,
  title: string,
  excludeRequirementId?: number
) {
  const rows = reader
    .select({
      id: requirements.id,
      code: requirements.code,
      title: requirements.title,
    })
    .from(requirements)
    .where(and(eq(requirements.projectId, projectId), isNull(requirements.deletedAt)))
    .all();
  return duplicateRequirementCodes(rows, title, excludeRequirementId);
}

function snapshot(
  row: typeof requirements.$inferSelect
): Record<string, unknown> {
  return {
    code: row.code,
    title: row.title,
    customerStatement: row.customerStatement,
    businessValue: row.businessValue,
    priority: row.priority,
    status: row.status,
    stage: row.stage,
    ownerUserId: row.ownerUserId,
    confirmationNote: row.confirmationNote,
    rejectionReason: row.rejectionReason,
  };
}

async function requirementWithAccess(
  user: { id: number; role: string },
  id: number,
  mode: "read" | "edit" | "manage",
  includeDeleted = false,
) {
  const rows = await database()
    .select()
    .from(requirements)
    .where(and(eq(requirements.id, id), includeDeleted ? undefined : isNull(requirements.deletedAt)))
    .limit(1);
  if (!rows[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "需求不存在" });
  const access = await requireProjectAccess(
    projectActor(user),
    rows[0].projectId,
    mode
  );
  return { current: rows[0], access };
}

function nextCode(
  tx: Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0],
  projectId: number
) {
  const latest = tx
    .select({ code: requirements.code })
    .from(requirements)
    .where(
      and(
        eq(requirements.projectId, projectId),
        like(requirements.code, "REQ-%")
      )
    )
    .orderBy(desc(requirements.code))
    .limit(1)
    .get();
  const n = latest ? Number.parseInt(latest.code.slice(4), 10) + 1 : 1;
  return `REQ-${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

function nextTaskCode(
  tx: Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0],
  projectId: number
) {
  const latest = tx
    .select({ code: projectPlanItems.code })
    .from(projectPlanItems)
    .where(
      and(
        eq(projectPlanItems.projectId, projectId),
        eq(projectPlanItems.itemType, "task")
      )
    )
    .orderBy(desc(projectPlanItems.code))
    .limit(1)
    .get();
  const n = latest ? Number.parseInt(latest.code.slice(5), 10) + 1 : 1;
  return `TASK-${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

export const requirementRouter = createRouter({
  ...requirementDeletionProcedures,
  list: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const rows = await database()
        .select({
          requirement: requirements,
          ownerName: sql<
            string | null
          >`coalesce(${users.displayName}, ${users.username})`,
          taskCount: sql<number>`(select count(*) from ${projectTaskRequirementLinks} ptrl inner join ${projectPlanItems} task on task.id = ptrl.task_id where ptrl.requirement_id = ${requirements.id} and task.deleted_at is null)`,
          sourceCount: sql<number>`(select count(*) from ${evidenceLinks} el where el.entity_type = 'requirement' and el.entity_id = ${requirements.id})`,
        })
        .from(requirements)
        .leftJoin(users, eq(users.id, requirements.ownerUserId))
        .where(
          and(
            eq(requirements.projectId, input.projectId),
            isNull(requirements.deletedAt)
          )
        )
        .orderBy(desc(requirements.id));
      return rows.map(row => ({
        ...row.requirement,
        ownerName: row.ownerName,
        taskCount: row.taskCount,
        sourceCount: row.sourceCount,
      }));
    }),
  get: protectedQuery
    .input(z.object({ requirementId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const { current } = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "read"
      );
      const sources = await database()
        .select({
          id: sourceDocuments.id,
          title: sourceDocuments.title,
          sourceType: sourceDocuments.sourceType,
          occurredAt: sourceDocuments.occurredAt,
        })
        .from(evidenceLinks)
        .innerJoin(
          sourceDocuments,
          eq(sourceDocuments.id, evidenceLinks.sourceDocumentId)
        )
        .where(
          and(
            eq(evidenceLinks.entityType, "requirement"),
            eq(evidenceLinks.entityId, current.id)
          )
        );
      return { ...current, sources };
    }),
  duplicateTitleCodes: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        title: fields.shape.title,
        excludeRequirementId: z.number().int().positive().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      return projectDuplicateTitleCodes(
        database(),
        input.projectId,
        input.title,
        input.excludeRequirementId
      );
    }),
  create: protectedQuery
    .input(
      fields.extend({
        priority: fields.shape.priority.default("medium"),
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        activityId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const created = tx
          .insert(requirements)
          .values({
            projectId: input.projectId,
            code: nextCode(tx, input.projectId),
            title: input.title,
            customerStatement: input.customerStatement ?? null,
            businessValue: input.businessValue ?? null,
            priority: input.priority,
            ownerUserId: input.ownerUserId ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "requirement",
          entityId: created.id,
          action: "requirement.created",
          eventType: "requirement",
          title: `创建需求草稿：${created.code} ${created.title}`,
          uniqueKey: `requirement:${created.id}:v0`,
          batchKey: activityBatchKey(
            input.projectId,
            ctx.user.id,
            input.activityId
          ),
          afterJson: snapshot(created),
        });
        return {
          ...created,
          duplicateCodes: projectDuplicateTitleCodes(
            tx,
            created.projectId,
            created.title,
            created.id
          ),
        };
      });
    }),
  update: protectedQuery
    .input(
      fields.partial().extend({
        stage: z.enum(REQUIREMENT_STAGES).optional(),
        requirementId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        changeReason: z.string().trim().max(1000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "edit"
      );
      if (loaded.current.status !== "proposed")
        await requireProjectAccess(
          projectActor(ctx.user),
          loaded.current.projectId,
          "manage"
        );
      if (loaded.current.status !== "proposed" && !input.changeReason?.trim())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "修改已确认需求必须填写变更原因",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      const changes = {
        ...(input.stage !== undefined ? { stage: input.stage } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.customerStatement !== undefined
          ? { customerStatement: input.customerStatement }
          : {}),
        ...(input.businessValue !== undefined
          ? { businessValue: input.businessValue }
          : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.ownerUserId !== undefined
          ? { ownerUserId: input.ownerUserId }
          : {}),
      };
      return database().transaction(tx => {
        const result = tx
          .update(requirements)
          .set({
            ...changes,
            version: sql`${requirements.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(requirements.id, input.requirementId),
              eq(requirements.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "需求已被其他人更新",
          });
        const after = {
          ...loaded.current,
          ...changes,
          version: loaded.current.version + 1,
        };
        if (loaded.current.status !== "proposed")
          tx.insert(requirementRevisions)
            .values({
              requirementId: loaded.current.id,
              revision: loaded.current.version + 1,
              beforeJson: snapshot(loaded.current),
              afterJson: snapshot(after),
              changeReason: input.changeReason!,
              changedBy: ctx.user.id,
            })
            .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "requirement",
          entityId: loaded.current.id,
          action: "requirement.updated",
          eventType: "requirement",
          title: `更新需求：${loaded.current.code} ${after.title}`,
          summary: input.changeReason,
          uniqueKey: `requirement:${loaded.current.id}:v${after.version}`,
          beforeJson: snapshot(loaded.current),
          afterJson: snapshot(after),
        });
        return {
          ...after,
          duplicateCodes:
            input.title === undefined
              ? []
              : projectDuplicateTitleCodes(
                  tx,
                  after.projectId,
                  after.title,
                  after.id
                ),
        };
      });
    }),
  confirm: protectedQuery
    .input(
      z.object({
        requirementId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        confirmationNote: z.string().trim().max(1000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "manage"
      );
      if (loaded.current.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有需求草稿可以确认",
        });
      const count = await database()
        .select({ n: sql<number>`count(*)` })
        .from(evidenceLinks)
        .where(
          and(
            eq(evidenceLinks.entityType, "requirement"),
            eq(evidenceLinks.entityId, loaded.current.id)
          )
        );
      if (!count[0]?.n && !input.confirmationNote?.trim())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "确认前请关联来源资料或填写人工确认说明",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const now = new Date();
        const result = tx
          .update(requirements)
          .set({
            status: "confirmed",
            confirmationNote: input.confirmationNote ?? null,
            confirmedBy: ctx.user.id,
            confirmedAt: now,
            version: sql`${requirements.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(requirements.id, loaded.current.id),
              eq(requirements.version, input.expectedVersion),
              eq(requirements.status, "proposed")
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "需求状态已变化" });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "requirement",
          entityId: loaded.current.id,
          action: "requirement.confirmed",
          eventType: "requirement",
          title: `确认需求：${loaded.current.code} ${loaded.current.title}`,
          summary: input.confirmationNote,
          uniqueKey: `requirement:${loaded.current.id}:confirmed`,
          beforeJson: snapshot(loaded.current),
          afterJson: { ...snapshot(loaded.current), status: "confirmed" },
        });
        return { ok: true };
      });
    }),
  confirmAndCreateTask: protectedQuery
    .input(
      z.object({
        requirementId: z.number().int().positive(),
        operationId: z.string().uuid().optional(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        confirmationNote: z.string().trim().max(1000).nullable().optional(),
        requirementOwnerUserId: z
          .number()
          .int()
          .positive()
          .nullable()
          .optional(),
        task: z.object({
          duplicateTitleConfirmation: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          title: z.string().trim().min(1).max(200),
          description: z.string().trim().max(5000).nullable().optional(),
          phaseId: z.number().int().positive().nullable().optional(),
          ownerUserId: z.number().int().positive().nullable().optional(),
          priority: z.enum(["high", "medium", "low"]).default("medium"),
          plannedStartDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable()
            .optional(),
          plannedEndDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable()
            .optional(),
          expectedOutcome: z.string().trim().max(5000).nullable().optional(),
          dependencyNote: z.string().trim().max(5000).nullable().optional(),
          notes: z.string().trim().max(5000).nullable().optional(),
        }),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      assertProjectPlanEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "manage"
      );
      const initialMembers = await listProjectMembers(loaded.current.projectId);
      return database().transaction(
        tx => {
          const op = beginTaskOperation(
            tx,
            projectActor(ctx.user),
            loaded.current.projectId,
            "confirmAndCreateTask",
            input,
            "manage"
          );
          if (op.replay) {
            const task = replayTasks(tx, op.project.id, op.replay.taskIds)[0];
            return {
              requirementId: input.requirementId,
              taskId: task.id,
              taskCode: task.code,
            };
          }
          const current = tx
            .select()
            .from(requirements)
            .where(
              and(
                eq(requirements.id, input.requirementId),
                eq(requirements.projectId, op.project.id),
                isNull(requirements.deletedAt)
              )
            )
            .get();
          if (!current)
            throw new TRPCError({ code: "NOT_FOUND", message: "需求不存在" });
          const latest = { current, access: { project: op.project } };
          assertTaskTitleApproved(tx, op.project.id, input.task.title, input.task.duplicateTitleConfirmation);
          if (latest.current.status !== "proposed")
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "只有需求草稿可以确认并安排任务",
            });
          if (latest.access.project.version !== input.expectedProjectVersion)
            throw new TRPCError({
              code: "CONFLICT",
              message: "项目已更新，请刷新后重试",
            });
          const evidence = tx
            .select({ n: sql<number>`count(*)` })
            .from(evidenceLinks)
            .where(
              and(
                eq(evidenceLinks.entityType, "requirement"),
                eq(evidenceLinks.entityId, latest.current.id)
              )
            )
            .all();
          if (!evidence[0]?.n && !input.confirmationNote?.trim())
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "确认前请关联来源资料或填写人工确认说明",
            });
          for (const userId of [
            input.requirementOwnerUserId,
            input.task.ownerUserId,
          ]) {
            if (userId && !initialMembers.some(member => member.userId === userId))
              throw new TRPCError({ code: "BAD_REQUEST", message: "负责人必须是当前项目成员" });
            assertTaskAssignee(tx, op.project.id, userId);
          }
          if (input.task.phaseId) {
            const phase = tx
              .select({ id: projectPlanItems.id })
              .from(projectPlanItems)
              .where(
                and(
                  eq(projectPlanItems.id, input.task.phaseId),
                  eq(projectPlanItems.projectId, latest.current.projectId),
                  eq(projectPlanItems.itemType, "phase"),
                  isNull(projectPlanItems.deletedAt)
                )
              )
              .limit(1)
              .all();
            if (!phase[0])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "所选项目阶段不存在",
              });
          }
          prepareTaskPeople(tx, op.project.id, input.task.ownerUserId ?? null, []);
          const now = new Date();
          const confirmed = tx
            .update(requirements)
            .set({
              status: "confirmed",
              ownerUserId:
                input.requirementOwnerUserId ?? latest.current.ownerUserId,
              confirmationNote: input.confirmationNote ?? null,
              confirmedBy: ctx.user.id,
              confirmedAt: now,
              version: sql`${requirements.version} + 1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(requirements.id, latest.current.id),
                eq(requirements.version, input.expectedVersion),
                eq(requirements.status, "proposed")
              )
            )
            .run();
          if (confirmed.changes !== 1)
            throw new TRPCError({
              code: "CONFLICT",
              message: "需求状态已变化",
            });

          const maxOrder =
            tx
              .select({
                value: sql<number>`coalesce(max(${projectPlanItems.sortOrder}), 0)`,
              })
              .from(projectPlanItems)
              .where(
                and(
                  eq(projectPlanItems.projectId, latest.current.projectId),
                  input.task.phaseId
                    ? eq(projectPlanItems.parentId, input.task.phaseId)
                    : sql`${projectPlanItems.parentId} IS NULL`
                )
              )
              .get()?.value ?? 0;
          const task = tx
            .insert(projectPlanItems)
            .values({
              projectId: latest.current.projectId,
              parentId: input.task.phaseId ?? null,
              itemType: "task",
              code: nextTaskCode(tx, latest.current.projectId),
              title: input.task.title,
              description: input.task.description ?? null,
              ownerUserId: input.task.ownerUserId ?? null,
              assignedBy: input.task.ownerUserId ? ctx.user.id : null,
              assignedAt: input.task.ownerUserId ? now : null,
              priority: input.task.priority,
              plannedStartDate: input.task.plannedStartDate ?? null,
              plannedEndDate: input.task.plannedEndDate ?? null,
              expectedOutcome: input.task.expectedOutcome ?? null,
              dependencyNote: input.task.dependencyNote ?? null,
              notes: input.task.notes ?? null,
              sortOrder: maxOrder + 10,
              createdBy: ctx.user.id,
            })
            .returning()
            .get();
          recordCreatedTask(tx, task, [input.requirementId], ctx.user.id);
          writeMemoryChange(tx, {
            project: latest.access.project,
            actorId: ctx.user.id,
            entityType: "requirement",
            entityId: latest.current.id,
            action: "requirement.confirmed_and_task_created",
            eventType: "requirement",
            importance: "key",
            title: `确认需求并安排任务：${latest.current.code} ${latest.current.title}`,
            summary: `${task.code} ${task.title}${task.ownerUserId ? "已分配" : "待分配"}`,
            uniqueKey: op.uniqueKey,
            metadata: op.metadata({ taskIds: [task.id] }),
            beforeJson: snapshot(latest.current),
            afterJson: {
              ...snapshot(latest.current),
              status: "confirmed",
              ownerUserId:
                input.requirementOwnerUserId ?? latest.current.ownerUserId,
              taskId: task.id,
            },
          });
          return {
            requirementId: latest.current.id,
            taskId: task.id,
            taskCode: task.code,
          };
        },
        { behavior: "immediate" }
      );
    }),
  changeStatus: protectedQuery
    .input(
      z.object({
        requirementId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        status: z.enum(["confirmed", "in_progress", "delivered", "rejected"]),
        reason: z.string().trim().max(1000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "manage"
      );
      const allowed: Record<string, string[]> = {
        proposed: ["rejected"],
        confirmed: ["in_progress", "rejected"],
        in_progress: ["delivered"],
        delivered: [],
        rejected: [],
      };
      if (!allowed[loaded.current.status]?.includes(input.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "不允许的需求状态变化",
        });
      if (input.status === "rejected" && !input.reason?.trim())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "拒绝需求必须填写原因",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const result = tx
          .update(requirements)
          .set({
            status: input.status,
            rejectionReason:
              input.status === "rejected"
                ? input.reason!
                : loaded.current.rejectionReason,
            version: sql`${requirements.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(requirements.id, loaded.current.id),
              eq(requirements.version, input.expectedVersion),
              eq(requirements.status, loaded.current.status)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "需求状态已变化" });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "requirement",
          entityId: loaded.current.id,
          action: "requirement.status_changed",
          eventType: "requirement",
          title: `需求状态：${loaded.current.code} → ${input.status}`,
          summary: input.reason,
          uniqueKey: `requirement:${loaded.current.id}:status:${input.status}:v${loaded.current.version + 1}`,
          beforeJson: { status: loaded.current.status },
          afterJson: { status: input.status },
        });
        return { ok: true };
      });
    }),
  history: protectedQuery
    .input(z.object({ requirementId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      await requirementWithAccess(ctx.user, input.requirementId, "read", true);
      return database()
        .select()
        .from(requirementRevisions)
        .where(eq(requirementRevisions.requirementId, input.requirementId))
        .orderBy(desc(requirementRevisions.revision));
    }),
  linkSource: protectedQuery
    .input(
      z.object({
        requirementId: z.number().int().positive(),
        sourceDocumentId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        activityId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "edit"
      );
      const source = await database()
        .select()
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.id, input.sourceDocumentId),
            eq(sourceDocuments.projectId, loaded.current.projectId),
            sql`${sourceDocuments.archivedAt} IS NULL`
          )
        )
        .limit(1);
      if (!source[0])
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "来源资料不存在或不属于该项目",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const link = tx
          .insert(evidenceLinks)
          .values({
            projectId: loaded.current.projectId,
            entityType: "requirement",
            entityId: loaded.current.id,
            sourceDocumentId: input.sourceDocumentId,
            createdBy: ctx.user.id,
          })
          .onConflictDoNothing()
          .run();
        if (link.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "requirement",
            entityId: loaded.current.id,
            action: "requirement.source_linked",
            eventType: "requirement",
            title: `需求关联资料：${loaded.current.code}`,
            summary: source[0].title,
            uniqueKey: `requirement:${loaded.current.id}:source:${input.sourceDocumentId}`,
            batchKey: activityBatchKey(
              loaded.current.projectId,
              ctx.user.id,
              input.activityId
            ),
          });
        return { linked: link.changes === 1 };
      });
    }),
  unlinkSource: protectedQuery
    .input(
      z.object({
        requirementId: z.number().int().positive(),
        sourceDocumentId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await requirementWithAccess(
        ctx.user,
        input.requirementId,
        "edit"
      );
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const deleted = tx
          .delete(evidenceLinks)
          .where(
            and(
              eq(evidenceLinks.entityType, "requirement"),
              eq(evidenceLinks.entityId, loaded.current.id),
              eq(evidenceLinks.sourceDocumentId, input.sourceDocumentId)
            )
          )
          .run();
        if (deleted.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "requirement",
            entityId: loaded.current.id,
            action: "requirement.source_unlinked",
            eventType: "requirement",
            title: `需求移除资料关联：${loaded.current.code}`,
            uniqueKey: `requirement:${loaded.current.id}:source:${input.sourceDocumentId}:removed:v${loaded.current.version}`,
          });
        return { unlinked: deleted.changes === 1 };
      });
    }),
});
