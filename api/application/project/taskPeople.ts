import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { projectPlanItems, projectPlanItemEvents } from "@db/schema";
import type { AppTransaction } from "../../queries/connection";
import { database, writeMemoryChange } from "../../services/projectMemoryAccess";
import { readTaskCollaborators, validateTaskPeople, replaceTaskCollaborators } from "../../../db/repositories/project-plan/taskPeople";

export function projectTaskPeople(projectId: number) {
  const people = readTaskCollaborators(database(), projectId);
  const byTask = new Map<number, typeof people>();
  for (const person of people) {
    const group = byTask.get(person.taskId) ?? [];
    group.push(person);
    byTask.set(person.taskId, group);
  }
  return byTask;
}

// Resolve omitted collaborators against persisted state inside the creation/save transaction.
export function prepareTaskPeople(tx: AppTransaction, projectId: number,
  ownerUserId: number | null, requestedIds?: number[], taskId?: number) {
  const previousIds = taskId === undefined ? [] : readTaskCollaborators(tx, projectId)
    .filter(person => person.taskId === taskId).map(person => person.userId);
  const collaboratorIds = validateTaskPeople(tx, projectId, ownerUserId, requestedIds ?? previousIds);
  return { previousIds, collaboratorIds };
}

export function assignTaskPeople(
  project: Parameters<typeof writeMemoryChange>[1]["project"],
  item: typeof projectPlanItems.$inferSelect,
  actorId: number,
  input: { taskId: number; ownerUserId: number | null; collaboratorIds?: number[]; expectedVersion: number }
) {
  return database().transaction(tx => {
    const { previousIds, collaboratorIds } = prepareTaskPeople(tx, item.projectId,
      input.ownerUserId, input.collaboratorIds, input.taskId);
    const beforePeople = { ownerUserId: item.ownerUserId, collaboratorIds: previousIds };
    const afterPeople = { ownerUserId: input.ownerUserId, collaboratorIds };
    const now = new Date();
    const result = tx
      .update(projectPlanItems)
      .set({
        ownerUserId: input.ownerUserId,
        assignedBy: input.ownerUserId ? actorId : null,
        assignedAt: input.ownerUserId ? now : null,
        version: sql`${projectPlanItems.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(projectPlanItems.id, item.id),
          eq(projectPlanItems.version, input.expectedVersion)
        )
      )
      .run();
    if (result.changes !== 1)
      throw new TRPCError({
        code: "CONFLICT",
        message: "任务已被其他人更新",
      });
    replaceTaskCollaborators(tx, item.projectId, input.taskId, collaboratorIds, actorId);
    tx.insert(projectPlanItemEvents)
      .values({
        itemId: item.id,
        eventType: input.ownerUserId ? "assigned" : "unassigned",
        oldValueJson: beforePeople,
        newValueJson: afterPeople,
        createdBy: actorId,
      })
      .run();
    writeMemoryChange(tx, {
      project,
      actorId,
      entityType: "project_plan_item",
      entityId: item.id,
      action: "project_plan.task_assigned",
      eventType: "project_state",
      importance: "detail",
      title: `${input.ownerUserId ? "分配" : "取消分配"}任务：${item.title}`,
      uniqueKey: `project_plan:${item.id}:assigned:v${item.version + 1}`,
      beforeJson: beforePeople,
      afterJson: afterPeople,
    });
    return { ok: true };
  });
}
