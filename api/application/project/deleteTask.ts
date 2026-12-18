import { TRPCError } from "@trpc/server";
import { projectPlanItemEvents } from "@db/schema";
import type { TaskDeletionInput } from "@contracts/taskDeletion";
import { inspectTaskRequirement } from "../../../db/repositories/project-plan/taskRequirement";
import { markTasksDeleted, readDeletedTaskIds } from "../../../db/repositories/project-plan/taskDeletion";
import { assertProjectMemoryWriteEnabled, assertProjectPlanEnabled } from "../../services/featureFlags";
import { database, projectActor, requireProjectAccess, writeMemoryChange } from "../../services/projectMemoryAccess";
import { beginTaskOperation } from "./taskOperations";

type Actor = { id: number; role: string };
type Target = { projectId: number; taskId: number };
async function authorize(user: Actor, projectId: number) {
  assertProjectMemoryWriteEnabled();
  assertProjectPlanEnabled();
  return requireProjectAccess(projectActor(user), projectId, "manage");
}

export async function previewTaskDeletion(user: Actor, input: Target) {
  const access = await authorize(user, input.projectId);
  return database().transaction(tx => {
    const op = beginTaskOperation(tx, projectActor(user), input.projectId,
      "preview_delete", { expectedProjectVersion: access.project.version }, "manage");
    const state = inspectTaskRequirement(tx, input);
    if (!state.valid)
      throw new TRPCError({ code: "CONFLICT", message: "任务存在异常归属，请先由项目负责人核对处理" });
    return {
      title: state.task.title,
      code: state.task.code,
      requirementId: state.requirementId,
      expectedVersion: state.task.version,
      expectedProjectVersion: op.project.version,
      expectedFingerprint: state.fingerprint,
    };
  });
}

export async function deleteTask(user: Actor, input: TaskDeletionInput) {
  await authorize(user, input.projectId);
  return database().transaction(tx => {
    // Permission/active account checks precede receipt replay; a stale exact
    // retry acknowledges only its original task and never repeats side effects.
    const op = beginTaskOperation(tx, projectActor(user), input.projectId,
      "delete_task", input, "manage");
    if (op.replay) return { status: "alreadyDeleted" as const, taskId: input.taskId };
    const before = inspectTaskRequirement(tx, input);
    if (!before.valid || before.task.version !== input.expectedVersion ||
      before.fingerprint !== input.expectedFingerprint)
      throw new TRPCError({ code: "CONFLICT", message: "任务或所属需求已变化，请重新核对后确认删除" });
    const now = new Date();
    markTasksDeleted(tx, input.projectId, [input.taskId], user.id, now);
    tx.insert(projectPlanItemEvents).values({
      itemId: input.taskId,
      eventType: "deleted",
      createdBy: user.id,
      oldValueJson: { title: before.task.title, version: before.task.version, links: before.snapshot },
      newValueJson: { deletedAt: now.toISOString(), deletedBy: user.id },
    }).run();
    writeMemoryChange(tx, {
      project: op.project,
      actorId: user.id,
      entityType: "project_plan_item",
      entityId: input.taskId,
      action: "project_plan.task_deleted",
      eventType: "project_state",
      importance: "key",
      title: `删除任务：${before.task.code} ${before.task.title}`,
      summary: "仅移除本任务，所属需求和其他任务保留；历史记录继续可查",
      uniqueKey: op.uniqueKey,
      metadata: op.metadata({ taskIds: [input.taskId], changed: true }),
      beforeJson: { title: before.task.title, version: before.task.version, links: before.snapshot },
      afterJson: { deletedAt: now.toISOString(), deletedBy: user.id },
    });
    return { status: "deleted" as const, taskId: input.taskId };
  }, { behavior: "immediate" });
}

// Called by the authorized AI-history query. Do not expose cross-project markers.
export function deletedHistoryTaskIds(projectId: number, ids: number[]) {
  return readDeletedTaskIds(database(), projectId, ids);
}
