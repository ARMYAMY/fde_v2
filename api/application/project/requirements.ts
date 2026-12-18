import { TRPCError } from "@trpc/server";
import {
  listRequirements, readDuplicateCodes, writeRequirements,
  type Requirement, type RequirementStore,
} from "../../../db/repositories/project/requirements";
import { canEditProject, canManageProject, type ProjectActor } from "../../../domain/project/access";
import { needsRequirementReason } from "../../../domain/project/manualRequirements";
import { activityBatchKey, requireProjectAccess } from "../../services/projectMemoryAccess";

type Fields = Pick<Requirement, "title" | "priority"> &
  Partial<Pick<Requirement, "customerStatement" | "businessValue" | "ownerUserId">>;

export async function listProjectRequirements(actor: ProjectActor, projectId: number) {
  await requireProjectAccess(actor, projectId, "read");
  return listRequirements(projectId);
}

export async function matchingRequirementCodes(
  actor: ProjectActor,
  input: { projectId: number; title: string; excludeRequirementId?: number }
) {
  await requireProjectAccess(actor, input.projectId, "edit");
  return readDuplicateCodes(input.projectId, input.title, input.excludeRequirementId);
}

export function snapshot(row: Requirement): Record<string, unknown> {
  return {
    code: row.code,
    title: row.title,
    customerStatement: row.customerStatement,
    businessValue: row.businessValue,
    priority: row.priority,
    status: row.status,
    stage: row.stage,
    ownerUserId: row.ownerUserId,
    confirmationNote: row.confirmationNote,
    rejectionReason: row.rejectionReason,
  };
}

// Resolve the account, project scope and current membership inside the write lock.
export function requireRequirementEditor(store: Pick<RequirementStore, "access">, actorId: number, projectId: number) {
  const account = store.access.getAccount(actorId);
  if (!account || account.status !== "approved")
    throw new TRPCError({ code: "FORBIDDEN", message: "账号已不可用" });
  const actor = { id: account.id, role: account.role };
  const project = store.access.getReadableProject(actor, projectId);
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership = store.access.getMembership(projectId, actorId) ?? null;
  if (!canEditProject(actor, project, membership))
    throw new TRPCError({ code: "FORBIDDEN", message: "只有项目成员可以修改项目资料" });
  return { actor, project };
}

function checkVersion(actual: number, expected: number) {
  if (actual !== expected)
    throw new TRPCError({ code: "CONFLICT", message: "项目已更新，请刷新后重试" });
}

export function createManualRequirement(
  actorId: number,
  input: Fields & { projectId: number; expectedProjectVersion: number; activityId?: string }
) {
  return writeRequirements(store => {
    const { project } = requireRequirementEditor(store, actorId, input.projectId);
    checkVersion(project.version, input.expectedProjectVersion);
    const now = new Date();
    const created = store.create({
      projectId: project.id,
      title: input.title,
      customerStatement: input.customerStatement ?? null,
      businessValue: input.businessValue ?? null,
      priority: input.priority,
      ownerUserId: input.ownerUserId ?? null,
      status: "confirmed",
      createdBy: actorId,
      confirmedBy: actorId,
      createdAt: now,
      confirmedAt: now,
    });
    store.record({
      project, actorId,
      entityType: "requirement",
      entityId: created.id,
      action: "requirement.created",
      eventType: "requirement",
      title: `手动创建已确认需求：${created.code} ${created.title}`,
      uniqueKey: `requirement:${created.id}:v0`,
      batchKey: activityBatchKey(project.id, actorId, input.activityId),
      occurredAt: now,
      metadata: { origin: "manual", status: created.status },
      afterJson: { ...snapshot(created), origin: "manual", confirmedBy: actorId, confirmedAt: now },
    });
    return { ...created, duplicateCodes: store.duplicates(created) };
  });
}

export function updateRequirement(
  actorId: number,
  input: Partial<Fields> & {
    requirementId: number; expectedVersion: number; expectedProjectVersion: number;
    stage?: Requirement["stage"]; changeReason?: string;
  }
) {
  const { requirementId, expectedVersion, expectedProjectVersion, changeReason, ...changes } = input;
  return writeRequirements(store => {
    const row = store.find(requirementId);
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "需求不存在" });
    const current = row.requirement;
    const { actor, project } = requireRequirementEditor(store, actorId, current.projectId);
    if (needsRequirementReason({ status: current.status, isManual: row.isManual }, changes)) {
      if (!canManageProject(actor, project))
        throw new TRPCError({ code: "FORBIDDEN", message: "只有项目负责人或管理员可以确认正式内容" });
      if (!changeReason?.trim())
        throw new TRPCError({ code: "BAD_REQUEST", message: "修改已确认需求必须填写变更原因" });
    }
    checkVersion(project.version, expectedProjectVersion);
    const after = store.update(requirementId, expectedVersion, changes);
    if (!after)
      throw new TRPCError({ code: "CONFLICT", message: "需求已被其他人更新" });
    const beforeJson = snapshot(current);
    const afterJson = snapshot(after);
    if (current.status !== "proposed")
      store.revise({
        requirementId, revision: after.version, beforeJson, afterJson,
        changeReason: changeReason ?? "", changedBy: actorId,
      });
    store.record({
      project, actorId,
      entityType: "requirement", entityId: requirementId,
      action: "requirement.updated", eventType: "requirement",
      title: `更新需求：${after.code} ${after.title}`,
      summary: changeReason,
      uniqueKey: `requirement:${requirementId}:v${after.version}`,
      beforeJson, afterJson,
    });
    return { ...after, duplicateCodes: changes.title === undefined ? [] : store.duplicates(after) };
  });
}
