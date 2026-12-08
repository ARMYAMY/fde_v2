import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { projectEvents, projectPlanItems, projects, users } from "@db/schema";
import type { AppTransaction } from "../../queries/connection";
import { projectScope } from "../../repositories/accessScope";
import { getCatalogMember } from "../../../db/repositories/project/catalogRepository";
import {
  canEditProject,
  canManageProject,
  type ProjectActor,
} from "../../../domain/project/access";

export type TaskOperationResult = { taskIds: number[]; changed?: boolean };

// Call only inside an IMMEDIATE transaction. Permission is checked before replay:
// a successful operation never grants access after membership/account revocation.
export function beginTaskOperation(
  tx: AppTransaction,
  actor: ProjectActor,
  projectId: number,
  action: string,
  input: { expectedProjectVersion: number; operationId?: string },
  mode: "edit" | "manage" = "edit"
) {
  const account = tx.select().from(users).where(eq(users.id, actor.id)).get();
  if (!account || account.status !== "approved")
    throw new TRPCError({ code: "FORBIDDEN", message: "账号已不可用" });
  const currentActor = { id: account.id, role: account.role };
  const project = tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), projectScope(currentActor)))
    .get();
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership = getCatalogMember(tx, projectId, actor.id) ?? null;
  if (
    !(mode === "manage"
      ? canManageProject(currentActor, project)
      : canEditProject(currentActor, project, membership))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "没有此次任务操作的权限",
    });

  const { operationId, ...body } = input;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ action, body }))
    .digest("hex");
  // Old clients have no operationId. Their exact versioned request is still
  // replay-safe; a deliberate new create uses a fresh project version.
  const uniqueKey = `task_operation:${projectId}:${actor.id}:${operationId ?? fingerprint}`;
  const prior = tx
    .select()
    .from(projectEvents)
    .where(eq(projectEvents.uniqueKey, uniqueKey))
    .get();
  let replay: TaskOperationResult | undefined;
  if (prior) {
    if (prior.metadataJson?.taskOperationHash !== fingerprint)
      throw new TRPCError({
        code: "CONFLICT",
        message: "同一次提交的内容已变化，请重新核对后提交",
      });
    replay = prior.metadataJson.taskOperationResult as TaskOperationResult;
    if (!replay || !Array.isArray(replay.taskIds))
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "任务操作回执不完整，请联系管理员核对",
      });
  } else if (project.version !== input.expectedProjectVersion) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目计划已更新，请刷新后核对再提交",
    });
  }
  return {
    project,
    actor: currentActor,
    replay,
    uniqueKey,
    metadata: (result: TaskOperationResult) => ({
      taskOperationHash: fingerprint,
      taskOperationResult: result,
    }),
  };
}

export function replayTasks(
  tx: AppTransaction,
  projectId: number,
  ids: number[]
) {
  const rows = ids.length
    ? tx
        .select()
        .from(projectPlanItems)
        .where(
          and(
            eq(projectPlanItems.projectId, projectId),
            inArray(projectPlanItems.id, ids)
          )
        )
        .all()
    : [];
  if (rows.length !== ids.length)
    throw new TRPCError({
      code: "CONFLICT",
      message: "原操作已完成，部分任务已移除，请刷新核对；不会重复创建",
    });
  // Return current records (including logical deletion), never restore an old snapshot.
  return ids.map(id => rows.find(row => row.id === id)!);
}

export function assertTaskAssignee(
  tx: AppTransaction,
  projectId: number,
  userId?: number | null
) {
  if (userId && !getCatalogMember(tx, projectId, userId))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "任务只能分配给当前项目成员",
    });
}
