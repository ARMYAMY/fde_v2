import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { projectMembers, projectTaskCollaborators, users } from "../../schema";
import type { AppDatabase, AppTransaction } from "../../../api/queries/connection";

export function readTaskCollaborators(
  db: AppDatabase | AppTransaction,
  projectId: number,
  taskIds?: number[]
) {
  return db.select({ taskId: projectTaskCollaborators.taskId, userId: users.id,
    username: users.username, displayName: users.displayName })
    .from(projectTaskCollaborators)
    .innerJoin(users, eq(users.id, projectTaskCollaborators.userId))
    .where(and(
      eq(projectTaskCollaborators.projectId, projectId),
      taskIds === undefined ? undefined : inArray(projectTaskCollaborators.taskId, taskIds)
    ))
    .orderBy(projectTaskCollaborators.taskId, projectTaskCollaborators.userId).all();
}

export function validateTaskPeople(tx: AppTransaction, projectId: number,
  ownerUserId: number | null, collaboratorIds: number[]) {
  const ids = [...new Set(collaboratorIds)].sort((a, b) => a - b);
  if (ownerUserId !== null && ids.includes(ownerUserId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "主负责人不能同时是协作人" });
  }
  const members = tx.select({ id: users.id }).from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt),
      eq(users.status, "approved"))).all();
  const eligible = new Set(members.map(member => member.id));
  const people = ownerUserId === null ? ids : [ownerUserId, ...ids];
  if (people.some(id => !eligible.has(id))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "人员分工未保存，请重新选择当前项目的有效成员" });
  }
  return ids;
}

export function replaceTaskCollaborators(tx: AppTransaction, projectId: number,
  taskId: number, userIds: number[], actorId: number) {
  tx.delete(projectTaskCollaborators).where(eq(projectTaskCollaborators.taskId, taskId)).run();
  if (userIds.length) tx.insert(projectTaskCollaborators).values(userIds.map(userId => ({
    projectId, taskId, userId, createdBy: actorId,
  }))).run();
}
