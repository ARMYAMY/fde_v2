import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import {
  projectPlanItems,
  projectTaskRequirementLinks as links,
  requirements,
} from "@db/schema";
import type { AppTransaction } from "../../../api/queries/connection";

type TaskTarget = { projectId: number; taskId: number };

function currentOwners(tx: AppTransaction, target: TaskTarget) {
  const task = tx
    .select({ id: projectPlanItems.id })
    .from(projectPlanItems)
    .where(
      and(
        eq(projectPlanItems.id, target.taskId),
        eq(projectPlanItems.projectId, target.projectId),
        eq(projectPlanItems.itemType, "task"),
        isNull(projectPlanItems.deletedAt)
      )
    )
    .get();
  if (!task)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "当前项目中找不到此任务",
    });
  const rows = tx
    .select()
    .from(links)
    .where(eq(links.taskId, target.taskId))
    .all();
  if (rows.some(row => row.projectId !== target.projectId))
    throw new TRPCError({
      code: "CONFLICT",
      message: "任务关联数据异常，请核对项目归属",
    });
  return rows;
}

export function assignTaskRequirement(
  tx: AppTransaction,
  target: TaskTarget,
  requested: readonly number[],
  actorId: number,
  options: { previousRequirementId?: number; requireConfirmed?: boolean } = {}
) {
  const owners = currentOwners(tx, target);
  if (owners.length > 1)
    throw new TRPCError({
      code: "CONFLICT",
      message: "任务关联了多条历史需求，请先明确归属",
    });
  const previous = owners[0];
  const ids = requested.length
    ? [...new Set(requested)]
    : owners.map(row => row.requirementId);
  if (ids.length !== 1)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "每项任务必须选择同项目的一条所属需求",
    });
  const next = tx
    .select()
    .from(requirements)
    .where(
      and(
        eq(requirements.id, ids[0]),
        eq(requirements.projectId, target.projectId),
        isNull(requirements.deletedAt)
      )
    )
    .get();
  if (
    !next ||
    next.status === "rejected" ||
    (options.requireConfirmed && next.status === "proposed")
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "所选需求不可用于当前项目的任务",
    });
  if (previous?.requirementId === next.id) return false;
  if (previous?.requirementId !== options.previousRequirementId)
    throw new TRPCError({
      code: "CONFLICT",
      message: "任务已有其他归属，请刷新后明确改挂目标",
    });
  if (previous) tx.delete(links).where(eq(links.id, previous.id)).run();
  tx.insert(links)
    .values({ ...target, requirementId: next.id, createdBy: actorId })
    .run();
  return true;
}

export function unlinkHistoricalRequirement(
  tx: AppTransaction,
  target: TaskTarget,
  requirementId: number
) {
  const owners = currentOwners(tx, target);
  const link = owners.find(row => row.requirementId === requirementId);
  if (!link) return false;
  if (owners.length === 1)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "必须保留一条所属需求，请选择改挂到其他需求",
    });
  tx.delete(links).where(eq(links.id, link.id)).run();
  return true;
}
