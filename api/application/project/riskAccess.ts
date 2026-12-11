import { TRPCError } from "@trpc/server";
import type { RiskAccessReader } from "../../../db/repositories/project-risk/riskAccessRepository";
import type { ProjectActor } from "../../../domain/project/access";
import {
  canEditProject,
  canManageProject,
} from "../../../domain/project/access";

// Writers call within an IMMEDIATE transaction; never authorize from stale UI state.
export function requireRiskProject(
  reader: RiskAccessReader,
  actor: ProjectActor,
  projectId: number,
  mode: "read" | "edit" | "manage" = "edit"
) {
  const account = reader.getAccount(actor.id);
  if (!account || account.status !== "approved")
    throw new TRPCError({ code: "FORBIDDEN", message: "账号已不可用" });
  const currentActor = { id: account.id, role: account.role };
  const project = reader.getReadableProject(currentActor, projectId);
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership = reader.getMembership(projectId, actor.id) ?? null;
  if (
    (mode === "manage" && !canManageProject(currentActor, project)) ||
    (mode === "edit" && !canEditProject(currentActor, project, membership))
  )
    throw new TRPCError({ code: "FORBIDDEN", message: "没有风险操作权限" });
  return { project, actor: currentActor };
}

export function requireRiskAccess(
  reader: RiskAccessReader,
  actor: ProjectActor,
  riskId: number,
  mode: "read" | "edit" | "manage" = "edit"
) {
  const risk = reader.getRisk(riskId);
  if (!risk || risk.deletedAt) throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在或已删除" });
  const access = requireRiskProject(reader, actor, risk.projectId, mode);
  if (
    mode === "edit" &&
    risk.ownerUserId !== actor.id &&
    !canManageProject(access.actor, access.project)
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有风险负责人或项目管理者可以编辑此风险",
    });
  return { ...access, risk };
}
