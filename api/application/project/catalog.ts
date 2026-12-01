import { TRPCError } from "@trpc/server";
import {
  canManageProject,
  type ProjectActor,
} from "../../../domain/project/access";
import {
  addCatalogMember,
  getCatalogMember,
  getCatalogUser,
  updateCatalogMemberAccess,
  updateCatalogProject,
} from "../../../db/repositories/project/catalogRepository";
import { getProjectRow } from "../../repositories/projectRepository";
import {
  withProjectWriteTransaction,
  writeAudit,
  writeStateHistory,
} from "../../repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../services/domainOutbox";
import { conflict, notFound } from "./writeAccess";

async function manageableProject(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) notFound();
  if (!canManageProject(actor, project)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或管理员可以执行该操作",
    });
  }
  return project;
}

export async function changeProjectBlocked(
  actor: ProjectActor,
  input: {
    projectId: number;
    blocked: boolean;
    expectedVersion: number;
    reason: string;
  }
) {
  const project = await manageableProject(actor, input.projectId);
  if (input.blocked && project.status !== "active") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "只有进行中的项目可以标记为受阻",
    });
  }
  if (project.version !== input.expectedVersion) conflict();
  if (project.isBlocked === Number(input.blocked)) return project;
  return withProjectWriteTransaction(tx => {
    const now = new Date();
    const changes = { isBlocked: input.blocked ? 1 : 0 };
    if (
      updateCatalogProject(tx, project.id, input.expectedVersion, changes, now)
        .changes !== 1
    )
      conflict();
    const after = { ...project, ...changes, version: project.version + 1 };
    writeStateHistory(
      tx,
      project.id,
      "blocked_changed",
      actor.id,
      project,
      after,
      input.reason
    );
    writeAudit(
      tx,
      actor.id,
      "project",
      project.id,
      "project.blocked_changed",
      project,
      after
    );
    enqueueDomainEvent(tx, {
      eventType: "project.blocked_changed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: after.version,
      payload: { projectId: project.id, reason: input.reason },
    });
    return after;
  });
}

export async function transferProjectOwner(
  actor: ProjectActor,
  input: { projectId: number; ownerUserId: number; expectedVersion: number }
) {
  const project = await manageableProject(actor, input.projectId);
  return withProjectWriteTransaction(tx => {
    const nextUser = getCatalogUser(tx, input.ownerUserId);
    if (!nextUser || nextUser.status !== "approved") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "项目负责人必须是正常账号",
      });
    }
    if (project.version !== input.expectedVersion) conflict();
    if (project.ownerUserId === input.ownerUserId) return project;

    const now = new Date();
    const changes = { ownerUserId: input.ownerUserId };
    if (
      updateCatalogProject(tx, project.id, input.expectedVersion, changes, now)
        .changes !== 1
    )
      conflict();
    const previous = getCatalogMember(tx, project.id, project.ownerUserId);
    if (!previous)
      addCatalogMember(tx, project.id, project.ownerUserId, actor.id);
    else if (
      previous.role === "owner" ||
      previous.role === "observer" ||
      previous.canViewConfidential !== 1
    )
      updateCatalogMemberAccess(
        tx,
        previous.id,
        previous.role === "owner" || previous.role === "observer"
          ? "fde"
          : previous.role,
        now
      );
    const next = getCatalogMember(tx, project.id, input.ownerUserId);
    if (!next) addCatalogMember(tx, project.id, input.ownerUserId, actor.id);
    else if (next.role === "observer" || next.canViewConfidential !== 1)
      updateCatalogMemberAccess(
        tx,
        next.id,
        next.role === "observer" ? "fde" : next.role,
        now
      );

    const after = { ...project, ...changes, version: project.version + 1 };
    writeStateHistory(
      tx,
      project.id,
      "owner_changed",
      actor.id,
      project,
      after
    );
    writeAudit(
      tx,
      actor.id,
      "project",
      project.id,
      "project.owner_changed",
      project,
      after
    );
    enqueueDomainEvent(tx, {
      eventType: "project.owner_changed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: after.version,
      payload: {
        projectId: project.id,
        fromUserId: project.ownerUserId,
        toUserId: input.ownerUserId,
      },
    });
    return after;
  });
}
