import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { projectPlanItems } from "../../schema";
import type { AppTransaction } from "../../../api/queries/connection";

export function nextCode(
  tx: AppTransaction,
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

export type NewTask = Pick<typeof projectPlanItems.$inferInsert,
  "title" | "description" | "ownerUserId" | "priority" | "plannedStartDate" |
  "plannedEndDate" | "estimatedDays" | "expectedOutcome" | "dependencyNote" | "notes"
> & { requirementIds: number[]; duplicateTitleConfirmation?: string };

export function lastTaskOrder(tx: AppTransaction, input: { projectId: number; phaseId?: number | null }) {
  return tx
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
}

export function insertTask(tx: AppTransaction, actorId: number, input: { projectId: number; phaseId?: number | null },
  task: NewTask, sortOrder: number) {
  return tx
    .insert(projectPlanItems)
    .values({
      projectId: input.projectId,
      parentId: input.phaseId ?? null,
      itemType: "task",
      code: nextCode(tx, input.projectId, "task"),
      title: task.title,
      description: task.description ?? null,
      ownerUserId: task.ownerUserId ?? null,
      assignedBy: task.ownerUserId ? actorId : null,
      assignedAt: task.ownerUserId ? new Date() : null,
      priority: task.priority,
      plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
      estimatedDays: task.estimatedDays ?? null,
      expectedOutcome: task.expectedOutcome ?? null,
      dependencyNote: task.dependencyNote ?? null,
      notes: task.notes ?? null,
      sortOrder,
      createdBy: actorId,
    })
    .returning()
    .get();
}
