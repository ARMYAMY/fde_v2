import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  projectPlanItems,
  projects,
  projectTaskRequirementLinks,
  requirements,
  users,
} from "@db/schema";
import type { RequirementDeletionPreview } from "@contracts/requirementDeletion";
import { canManageProject } from "../../../domain/project/access";
import type { AppTransaction } from "../../../api/queries/connection";

type Target = { projectId: number; requirementId: number };

export function readTarget(tx: AppTransaction, input: Target, actorId: number) {
  const project = tx
    .select()
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .get();
  const actor = tx
    .select({ id: users.id, role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, actorId))
    .get();
  if (
    !project ||
    actor?.status !== "approved" ||
    !canManageProject(actor, project)
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或系统管理员可以删除需求",
    });
  const requirement = tx
    .select()
    .from(requirements)
    .where(
      and(
        eq(requirements.projectId, project.id),
        eq(requirements.id, input.requirementId)
      )
    )
    .get();
  if (!requirement)
    throw new TRPCError({ code: "NOT_FOUND", message: "需求不存在" });
  return { project, requirement };
}

export function readImpact(
  tx: AppTransaction,
  { project, requirement }: ReturnType<typeof readTarget>
) {
  const links = projectTaskRequirementLinks;
  const rows = tx
    .select({
      task: projectPlanItems,
      linkProject: links.projectId,
      ownerCount: sql<number>`(select count(*) from ${links} other where other.task_id = ${links.taskId})`,
    })
    .from(links)
    .leftJoin(projectPlanItems, eq(projectPlanItems.id, links.taskId))
    .where(eq(links.requirementId, requirement.id))
    .orderBy(asc(links.taskId))
    .all();
  const tasks: [number, number][] = [];
  const blockedTasks: RequirementDeletionPreview["blockedTasks"] = [];
  for (const { task, linkProject, ownerCount } of rows) {
    if (
      !task ||
      task.itemType !== "task" ||
      task.projectId !== project.id ||
      linkProject !== project.id
    )
      throw new TRPCError({
        code: "CONFLICT",
        message: "任务关联数据异常，请先核对项目归属",
      });
    if (task.deletedAt) continue;
    tasks.push([task.id, task.version]);
    if (ownerCount !== 1)
      blockedTasks.push({ code: task.code, title: task.title });
  }
  const confirmation = createHash("sha256")
    .update(
      JSON.stringify([
        project.id,
        project.version,
        requirement.id,
        requirement.version,
        tasks,
      ])
    )
    .digest("hex");
  const preview: RequirementDeletionPreview = {
    title: requirement.title,
    taskCount: tasks.length,
    confirmation,
    blockedTasks,
  };
  return { preview, taskIds: tasks.map(([id]) => id) };
}

export function markDeleted(
  tx: AppTransaction,
  { project, requirement }: ReturnType<typeof readTarget>,
  actorId: number,
  expectedCount: number
) {
  const now = new Date();
  const marker = { deletedAt: now, deletedBy: actorId, updatedAt: now };
  const linkedIds = tx
    .select({ id: projectTaskRequirementLinks.taskId })
    .from(projectTaskRequirementLinks)
    .where(eq(projectTaskRequirementLinks.requirementId, requirement.id));
  const tasks = tx
    .update(projectPlanItems)
    .set({ ...marker, version: sql`${projectPlanItems.version} + 1` })
    .where(
      and(
        eq(projectPlanItems.projectId, project.id),
        eq(projectPlanItems.itemType, "task"),
        isNull(projectPlanItems.deletedAt),
        inArray(projectPlanItems.id, linkedIds)
      )
    )
    .run();
  const deleted = tx
    .update(requirements)
    .set({ ...marker, version: sql`${requirements.version} + 1` })
    .where(
      and(eq(requirements.id, requirement.id), isNull(requirements.deletedAt))
    )
    .run();
  if (tasks.changes !== expectedCount || deleted.changes !== 1)
    throw new TRPCError({
      code: "CONFLICT",
      message: "删除范围已变化，请重新确认",
    });
  return now;
}
