import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { projects, projectRisks, users } from "@db/schema";
import type { AppTransaction } from "../../queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import {
  canEditProject,
  canManageProject,
} from "../../../domain/project/access";
import { getCatalogMember } from "../../../db/repositories/project/catalogRepository";
import { projectScope } from "../../repositories/accessScope";

// Writers call within an IMMEDIATE transaction; never authorize from stale UI state.
export function requireRiskProject(
  tx: AppTransaction,
  actor: ProjectActor,
  projectId: number,
  mode: "read" | "edit" | "manage" = "edit"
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
    (mode === "manage" && !canManageProject(currentActor, project)) ||
    (mode === "edit" && !canEditProject(currentActor, project, membership))
  )
    throw new TRPCError({ code: "FORBIDDEN", message: "没有风险操作权限" });
  return { project, actor: currentActor };
}

export function requireRiskAccess(
  tx: AppTransaction,
  actor: ProjectActor,
  riskId: number,
  mode: "read" | "edit" | "manage" = "edit"
) {
  const risk = tx
    .select()
    .from(projectRisks)
    .where(eq(projectRisks.id, riskId))
    .get();
  if (!risk) throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在" });
  const access = requireRiskProject(tx, actor, risk.projectId, mode);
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
