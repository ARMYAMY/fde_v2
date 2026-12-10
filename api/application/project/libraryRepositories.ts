import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { RepositoryInput } from "../../../contracts/projectLibraryRepositories";
import type { ProjectActor } from "../../../domain/project/access";
import { withLibraryRepositories } from "../../../db/repositories/project/libraryRepositories";
import { requireRiskProject } from "./riskAccess";
import { env } from "../../lib/env";

export function listRepositories(actor: ProjectActor, projectId: number) {
  return withLibraryRepositories(projectId, false, store => {
    requireRiskProject(store.access, actor, projectId, "read");
    return store.entries(env.featureProjectGithubSync);
  });
}

export function findRepositoryOperation(actor: ProjectActor, projectId: number, operationId: string) {
  return withLibraryRepositories(projectId, false, store => {
    requireRiskProject(store.access, actor, projectId, "read");
    const receipt = store.receipt(actor.id, operationId);
    return receipt ? store.entries(env.featureProjectGithubSync).find(row => row.id === receipt.recordId) ?? null : null;
  });
}

export function maintainRepository(actor: ProjectActor, input: RepositoryInput) {
  return withLibraryRepositories(input.projectId, true, store => {
    const { project } = requireRiskProject(store.access, actor, input.projectId, "edit");
    const all = store.entries(true);
    const entries = env.featureProjectGithubSync ? all : all.filter(row => !row.id.startsWith("github:"));
    const receipt = store.receipt(actor.id, input.operationId);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) throw new TRPCError({code: "CONFLICT", message: "原操作内容已改变"});
      const saved = entries.find(row => row.id === receipt.recordId);
      if (!saved) throw new TRPCError({code: "NOT_FOUND", message: "记录已不可用"});
      return saved;
    }
    const prior = entries.find(row => row.id === input.id);
    if (input.id && !prior) throw new TRPCError({code: "NOT_FOUND", message: "仓库不存在"});
    if ((prior?.version ?? 0) !== input.expectedVersion)
      throw new TRPCError({code: "CONFLICT", message: "仓库已更新，请核对最新版本"});
    if (input.id?.startsWith("github:") && (prior?.url !== input.url || prior.branch !== input.branch))
      throw new TRPCError({code: "BAD_REQUEST", message: "请通过集成入口修改绑定信息"});
    if (all.some(row => row.id !== input.id && (row.name.trim().toLowerCase() === input.name.toLowerCase() || row.url === input.url)))
      throw new TRPCError({code: "CONFLICT", message: "项目内已存在同名或相同地址的仓库"});
    if (input.maintainerId !== null && input.maintainerId !== prior?.maintainerId &&
      (store.access.getAccount(input.maintainerId)?.status !== "approved" || !store.access.getMembership(input.projectId,input.maintainerId)))
      throw new TRPCError({code: "BAD_REQUEST", message: "请选择有效项目成员"});
    const id = input.id ?? "link:" + randomUUID();
    store.save(id, input, actor.id, fingerprint);
    const saved = store.entries(env.featureProjectGithubSync).find(row => row.id === id)!;
    store.recordChange({
      project, actorId: actor.id, entityType: "project", entityId: project.id,
      action: "library.repository_saved", eventType: "delivery", importance: "detail",
      title: prior ? "编辑代码仓库信息" : "登记代码仓库",
      uniqueKey: `library-repository:${project.id}:${actor.id}:${input.operationId}`,
      metadata: { repositoryId: id }, beforeJson: prior ? {...prior} : null, afterJson: {...saved},
    });
    return saved;
  });
}
