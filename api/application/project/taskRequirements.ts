import { insertTask, lastTaskOrder, nextCode, type NewTask } from "@db/repositories/project-plan/createTask";
import { assertTaskTitleApproved } from "./taskTitles";
import { prepareTaskPeople } from "./taskPeople";
import { validatedPlanDates } from "./planDates";
import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import {
  projectPlanItems,
  projectPlanItemEvents,
  type projects,
} from "@db/schema";
import type { ProjectActor } from "../../../domain/project/access";
import type { AppTransaction } from "../../queries/connection";
import {
  assignTaskRequirement,
  inspectTaskRequirement,
  repairTaskRequirement,
} from "../../../db/repositories/project-plan/taskRequirement";
import {
  database,
  requireProjectAccess,
  writeMemoryChange,
} from "../../services/projectMemoryAccess";
import { beginTaskOperation } from "./taskOperations";

export function nextPhaseCode(tx: AppTransaction, projectId: number) {
  return nextCode(tx, projectId, "phase");
}

// Assignment rights and phase scope were checked by the caller. Record one batch change afterwards.
export function insertTasksIn(tx: AppTransaction, actorId: number,
  input: { projectId: number; phaseId?: number | null; tasks: NewTask[] }) {
  const maxOrder = lastTaskOrder(tx, input);
  return input.tasks.map((task, index) => {
    assertTaskTitleApproved(tx, input.projectId, task.title, task.duplicateTitleConfirmation);
    prepareTaskPeople(tx, input.projectId, task.ownerUserId ?? null, []);
    const row = insertTask(tx, actorId, input, { ...task, ...validatedPlanDates(task) }, maxOrder + (index + 1) * 10);
    recordCreatedTask(tx, row, task.requirementIds, actorId);
    return row;
  });
}

export function recordCreatedTask(
  tx: AppTransaction,
  task: typeof projectPlanItems.$inferSelect,
  requirementIds: number[],
  actorId: number
) {
  assignTaskRequirement(
    tx,
    { projectId: task.projectId, taskId: task.id },
    requirementIds,
    actorId,
    { requireConfirmed: true }
  );
  tx.insert(projectPlanItemEvents)
    .values({
      itemId: task.id,
      eventType: "created",
      createdBy: actorId,
      newValueJson: {
        code: task.code,
        title: task.title,
        itemType: task.itemType,
        parentId: task.parentId,
        ownerUserId: task.ownerUserId,
        priority: task.priority,
        status: task.status,
        progress: task.progress,
        plannedStartDate: task.plannedStartDate,
        plannedEndDate: task.plannedEndDate,
        expectedOutcome: task.expectedOutcome,
        actualOutcome: task.actualOutcome,
        blockerNote: task.blockerNote,
      },
    })
    .run();
}

export async function readTaskRequirementState(
  actor: ProjectActor,
  taskId: number
) {
  const task = database()
    .select()
    .from(projectPlanItems)
    .where(eq(projectPlanItems.id, taskId))
    .get();
  if (!task)
    throw new TRPCError({ code: "NOT_FOUND", message: "计划项不存在" });
  await requireProjectAccess(actor, task.projectId, "edit");
  return database().transaction(tx => {
    const state = inspectTaskRequirement(tx, {
      taskId,
      projectId: task.projectId,
    });
    return {
      valid: state.valid,
      fingerprint: state.fingerprint,
      linkCount: state.snapshot.length,
      requirementId: state.requirementId,
      taskVersion: state.task.version,
    };
  });
}

type ChangeInput = {
  requirementId: number;
  previousRequirementId?: number;
  expectedVersion?: number;
  expectedProjectVersion: number;
  operationId?: string;
  expectedFingerprint?: string;
  reason?: string;
};

export function changeTaskRequirement(
  project: typeof projects.$inferSelect,
  task: typeof projectPlanItems.$inferSelect,
  actor: ProjectActor,
  input: ChangeInput,
  operation: "link" | "unlink" | "repair"
) {
  return database().transaction(
    tx => {
      const op = beginTaskOperation(
        tx,
        actor,
        project.id,
        `requirement_${operation}`,
        input,
        operation === "repair" ? "manage" : "edit"
      );
      if (op.replay) return op.replay.changed ?? true;
      const target = { taskId: task.id, projectId: project.id };
      const before = inspectTaskRequirement(tx, target);
      if (
        input.expectedVersion !== undefined &&
        before.task.version !== input.expectedVersion
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "任务已被修改，请刷新后核对归属",
        });
      if (operation === "unlink")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "必须保留一条有效所属需求，请改挂；历史异常请使用核对归属",
        });
      if (operation !== "repair" && !before.valid)
        throw new TRPCError({
          code: "CONFLICT",
          message: "任务存在历史异常归属，请由项目负责人核对处理",
        });
      if (
        operation === "repair" &&
        (!input.reason?.trim() || !input.expectedFingerprint)
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "请核对历史关联并填写处理原因",
        });
      const changed =
        operation === "link"
          ? assignTaskRequirement(tx, target, [input.requirementId], actor.id, {
              ...input,
              requireConfirmed: true,
            })
          : (repairTaskRequirement(
              tx,
              target,
              input.requirementId,
              actor.id,
              input.expectedFingerprint!
            ),
            true);
      if (changed) {
        tx.update(projectPlanItems)
          .set({
            version: sql`${projectPlanItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectPlanItems.id, task.id))
          .run();
        tx.insert(projectPlanItemEvents)
          .values({
            itemId: task.id,
            eventType: "requirement_changed",
            oldValueJson: { links: before.snapshot },
            newValueJson: {
              requirementId: input.requirementId,
              reason: input.reason ?? null,
            },
            createdBy: actor.id,
          })
          .run();
      }
      // Even an acknowledged no-op gets a durable receipt, so later replays
      // cannot move a task back after another member has changed its owner.
      writeMemoryChange(tx, {
        project: op.project,
        actorId: actor.id,
        entityType: "project_plan_item",
        entityId: task.id,
        eventType: "project_state",
        action:
          operation === "repair"
            ? "project_plan.requirement_repaired"
            : "project_plan.requirement_linked",
        importance: "detail",
        title: `更新任务所属需求：${task.code}`,
        uniqueKey: op.uniqueKey,
        metadata: op.metadata({ taskIds: [task.id], changed }),
        beforeJson: { links: before.snapshot },
        afterJson: {
          requirementId: input.requirementId,
          reason: input.reason ?? null,
        },
      });
      return changed;
    },
    { behavior: "immediate" }
  );
}
