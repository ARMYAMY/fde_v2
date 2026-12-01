import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import type { ProjectUpdateSchema } from "@contracts/project";
import { canManageProject } from "../../../domain/project/access";
import type { ProjectActor } from "../../../domain/project/access";
import {
  updateProjectFields,
  withProjectWriteTransaction,
  writeAudit,
  writeStateHistory,
} from "../../repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../services/domainOutbox";
import { conflict, editableProject } from "./writeAccess";

export async function updateProject(
  actor: ProjectActor,
  input: z.infer<typeof ProjectUpdateSchema>
) {
  const { project } = await editableProject(actor, input.projectId);
  const accessLevelChanged = input.accessLevel !== undefined && input.accessLevel !== project.accessLevel;
  if (accessLevelChanged && !canManageProject(actor, project)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或管理员可以修改访问级别",
    });
  }
  const changes = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.background !== undefined ? { background: input.background } : {}),
    ...(input.objective !== undefined ? { objective: input.objective } : {}),
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
    ...(input.currentSituation !== undefined
      ? { currentSituation: input.currentSituation }
      : {}),
    ...(accessLevelChanged
      ? { accessLevel: input.accessLevel }
      : {}),
    ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
    ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
    ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
  };
  // Preserve the existing no-op: it returns before checking the supplied version.
  if (Object.keys(changes).length === 0) return project;
  const now = new Date();
  return withProjectWriteTransaction(tx => {
    const result = updateProjectFields(tx, project.id, input.expectedVersion, changes, now);
    if (result.changes !== 1) conflict();
    // Keep the historical response snapshot; DB memory metadata advances separately.
    const after = { ...project, ...changes, version: project.version + 1 };
    writeAudit(
      tx,
      actor.id,
      "project",
      project.id,
      "project.updated",
      project,
      after
    );
    if (
      input.accessLevel !== undefined &&
      input.accessLevel !== project.accessLevel
    ) {
      writeStateHistory(
        tx,
        project.id,
        "access_level_changed",
        actor.id,
        { accessLevel: project.accessLevel },
        { accessLevel: input.accessLevel }
      );
    }
    enqueueDomainEvent(tx, {
      eventType: "project.updated",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: { projectId: project.id, changedFields: Object.keys(changes) },
    });
    return after;
  });
}
