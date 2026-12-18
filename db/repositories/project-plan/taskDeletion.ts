import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { projectPlanItems } from "@db/schema";
import type { AppDatabase, AppTransaction } from "../../../api/queries/connection";

// Both requirement withdrawal and single-task deletion keep historical links and
// people assignments. Their effective lifetime is the linked task's deletedAt.
export function markTasksDeleted(
  tx: AppTransaction,
  projectId: number,
  taskIds: number[],
  actorId: number,
  now: Date
) {
  if (!taskIds.length) return;
  const result = tx.update(projectPlanItems).set({
    deletedAt: now,
    deletedBy: actorId,
    updatedAt: now,
    version: sql`${projectPlanItems.version} + 1`,
  }).where(and(
    eq(projectPlanItems.projectId, projectId),
    eq(projectPlanItems.itemType, "task"),
    isNull(projectPlanItems.deletedAt),
    inArray(projectPlanItems.id, taskIds)
  )).run();
  if (result.changes !== taskIds.length)
    throw new TRPCError({ code: "CONFLICT", message: "删除范围已变化，请重新确认" });
}

export function readDeletedTaskIds(db: AppDatabase, projectId: number, ids: number[]) {
  return new Set(ids.length ? db.select({ id: projectPlanItems.id }).from(projectPlanItems)
    .where(and(eq(projectPlanItems.projectId, projectId), eq(projectPlanItems.itemType, "task"),
      isNotNull(projectPlanItems.deletedAt), inArray(projectPlanItems.id, ids))).all().map(row => row.id) : []);
}
