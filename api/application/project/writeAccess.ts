import { TRPCError } from "@trpc/server";
import { canEditProject } from "../../../domain/project/access";
import type { ProjectActor } from "../../../domain/project/access";
import { getActiveMembership, getProjectRow } from "../../repositories/projectRepository";

export function notFound(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
}

export function conflict(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: "项目已被其他人更新，请刷新后重试",
  });
}

export async function editableProject(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) notFound();
  const membership =
    actor.role === "admin"
      ? null
      : await getActiveMembership(projectId, actor.id);
  if (!canEditProject(actor, project, membership)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "没有项目编辑权限" });
  }
  return { project, membership };
}
