import { TRPCError } from "@trpc/server";
import {
  markDeleted,
  readImpact,
  readTarget,
} from "../../../db/repositories/project-plan/requirementDeletion";
import {
  assertProjectMemoryWriteEnabled,
  assertProjectPlanEnabled,
} from "../../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../../services/projectMemoryAccess";

type User = { id: number; role: string };
type Target = { projectId: number; requirementId: number };

async function authorize(
  user: User,
  projectId: number
) {
  assertProjectMemoryWriteEnabled();
  assertProjectPlanEnabled();
  await requireProjectAccess(projectActor(user), projectId, "manage");
}

export async function previewDelete(user: User, input: Target) {
  await authorize(user, input.projectId);
  return database().transaction(tx => {
    const current = readTarget(tx, input, user.id);
    if (current.requirement.deletedAt)
      throw new TRPCError({ code: "NOT_FOUND", message: "需求已删除" });
    return readImpact(tx, current).preview;
  });
}

export async function deleteWithTasks(
  user: User,
  input: Target & { confirmation: string }
) {
  await authorize(user, input.projectId);
  return database().transaction(
    tx => {
      const current = readTarget(tx, input, user.id);
      const { project, requirement } = current;
      if (requirement.deletedAt) return { status: "alreadyDeleted" as const };
      const { preview, taskIds } = readImpact(tx, current);
      if (
        preview.blockedTasks.length ||
        preview.confirmation !== input.confirmation
      )
        return { status: "changed" as const, preview };
      const now = markDeleted(tx, current, user.id, preview.taskCount);
      writeMemoryChange(tx, {
        project,
        actorId: user.id,
        entityType: "requirement",
        entityId: requirement.id,
        action: "requirement.deleted",
        eventType: "requirement",
        importance: "key",
        title: `删除需求：${requirement.code} ${requirement.title}`,
        summary: `一并删除 ${preview.taskCount} 项任务`,
        uniqueKey: `requirement:${requirement.id}:deleted`,
        beforeJson: {
          title: requirement.title,
          version: requirement.version,
          taskIds,
        },
        afterJson: {
          deletedAt: now.toISOString(),
          taskCount: preview.taskCount,
        },
      });
      return { status: "deleted" as const, taskCount: preview.taskCount };
    },
    { behavior: "immediate" }
  );
}
