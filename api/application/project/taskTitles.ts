import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { AppTransaction } from "../../queries/connection";
import type { TaskTitleCheck } from "../../../contracts/taskTitles";
import { normalizeProjectTitle } from "../../../domain/project/requirementTitles";
import { findTaskTitles } from "../../../db/repositories/project-plan/taskTitles";
import {
  database,
  requireProjectAccess,
} from "../../services/projectMemoryAccess";
import type { ProjectActor } from "../../../domain/project/access";

function check(
  reader: Pick<AppTransaction, "select">,
  projectId: number,
  title: string,
  excludeTaskId?: number
): TaskTitleCheck {
  const matches = findTaskTitles(reader, projectId, title, excludeTaskId);
  return {
    matches,
    confirmation: createHash("sha256")
      .update(
        JSON.stringify([
          projectId,
          normalizeProjectTitle(title),
          excludeTaskId ?? null,
          matches,
        ])
      )
      .digest("hex"),
  };
}
export async function checkTaskTitle(
  actor: ProjectActor,
  input: {
    projectId: number;
    title: string;
    excludeTaskId?: number;
  }
) {
  await requireProjectAccess(actor, input.projectId, "edit");
  return database().transaction(tx =>
    check(tx, input.projectId, input.title, input.excludeTaskId)
  );
}

// Call inside the existing write transaction after permission/version/replay checks.
// A confirmation only acknowledges the exact matching set the user actually saw.
export function assertTaskTitleApproved(
  tx: AppTransaction,
  projectId: number,
  title: string,
  confirmation?: string,
  excludeTaskId?: number
) {
  if (excludeTaskId === undefined && normalizeProjectTitle(title) === "新任务")
    return;
  const current = check(tx, projectId, title, excludeTaskId);
  if (current.matches.length && confirmation !== current.confirmation)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "本项目已有同名任务，或同名任务已变化；本次未保存，请重新核对后确认。",
    });
}
