import { TRPCError } from "@trpc/server";
import {
  githubSyncTransaction,
  type GithubSyncStore,
  type GithubEventLink,
} from "../../../db/repositories/project/githubSyncRepository";
import type { ProjectActor } from "../../../domain/project/access";
import { collectGitHubEvents } from "../../integrations/github";
import { requireRiskProject } from "./riskAccess";

function checkedBinding(
  store: GithubSyncStore,
  actor: ProjectActor,
  repositoryId: number
) {
  const repository = store.binding(repositoryId);
  if (!repository)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "GitHub 仓库不存在或已移入回收站",
    });
  const access = requireRiskProject(
    store.access,
    actor,
    repository.projectId,
    "manage"
  );
  return { repository, access };
}

export const getManagedGithubBinding = (
  actor: ProjectActor,
  repositoryId: number
) =>
  githubSyncTransaction(false, store =>
    checkedBinding(store, actor, repositoryId)
  );

export function listGithubBindings(actor: ProjectActor, projectId: number) {
  return githubSyncTransaction(false, store => {
    requireRiskProject(store.access, actor, projectId, "read");
    return store.list(projectId);
  });
}

export function listGithubUnmatched(
  actor: ProjectActor,
  projectId: number,
  limit: number,
  repositoryId?: number
) {
  return githubSyncTransaction(false, store => {
    requireRiskProject(store.access, actor, projectId, "read");
    return store.unmatched(projectId, limit, repositoryId);
  });
}

export function confirmGithubEventLink(
  actor: ProjectActor,
  input: GithubEventLink
) {
  return githubSyncTransaction(true, store => {
    const event = store.event(input.externalEventId);
    if (!event)
      throw new TRPCError({ code: "NOT_FOUND", message: "代码记录不存在" });
    const { access, repository } = checkedBinding(
      store,
      actor,
      event.repositoryId
    );
    if (repository.projectId !== event.projectId)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "代码记录不属于该仓库",
      });
    if (!store.hasTarget(event.projectId, input.targetType, input.targetId))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "关联目标不存在或不属于当前项目",
      });
    store.linkEvent(event.projectId, input, actor.id);
    store.record({
      project: access.project,
      actorId: actor.id,
      entityType: "external_event",
      entityId: event.id,
      action: "github.event_linked",
      eventType: "delivery",
      importance: "detail",
      title: `关联代码记录：${event.title}`,
      uniqueKey: `github-event:${event.id}:${input.targetType}:${input.targetId}`,
      auditSource: "github_sync",
    });
    return { ok: true };
  });
}

export function unbindGithubBinding(actor: ProjectActor, repositoryId: number) {
  return githubSyncTransaction(true, store => {
    const { repository, access } = checkedBinding(store, actor, repositoryId);
    if (repository.status !== "archived") {
      store.archive(repositoryId);
      store.record({
        project: access.project,
        actorId: actor.id,
        entityType: "project_repository",
        entityId: repositoryId,
        action: "github.repository_unbound",
        eventType: "delivery",
        importance: "normal",
        title: `停用GitHub仓库：${repository.owner}/${repository.name}`,
        uniqueKey: `github-repository:${repositoryId}:unbound`,
      });
    }
    return { ok: true };
  });
}

export async function syncGithubBinding(
  actor: ProjectActor,
  repositoryId: number
) {
  const { repository, lease } = githubSyncTransaction(true, store => {
    const { repository } = checkedBinding(store, actor, repositoryId);
    if (repository.status !== "active")
      throw new TRPCError({ code: "BAD_REQUEST", message: "该仓库绑定已停用" });
    const lease = store.claim(repositoryId);
    if (!lease)
      throw new TRPCError({
        code: "CONFLICT",
        message: "当前仓库无法领取同步任务，请刷新",
      });
    return { repository, lease };
  });

  const ownsClaim = (store: GithubSyncStore) => {
    const current = store.binding(repositoryId);
    const claim = store.lease(repositoryId);
    return (
      current?.version === repository.version &&
      current.status === "active" &&
      claim?.version === lease.version &&
      claim.status === "running"
    );
  };
  const superseded = () =>
    new TRPCError({
      code: "CONFLICT",
      message: "仓库状态已变化，此次同步结果已丢弃",
    });
  try {
    const events = await collectGitHubEvents({
      owner: repository.owner,
      name: repository.name,
      defaultBranch: repository.defaultBranch,
      since: lease.lastCompletedAt ?? repository.lastSyncedAt,
    });
    return githubSyncTransaction(true, store => {
      if (!ownsClaim(store)) throw superseded();
      const { access } = checkedBinding(store, actor, repositoryId);
      const completedAt = new Date();
      store.finish(repository.projectId, repositoryId, events, completedAt);
      store.record({
        project: access.project,
        actorId: actor.id,
        entityType: "project_repository",
        entityId: repositoryId,
        action: "github.repository_synced",
        eventType: "delivery",
        importance: "detail",
        title: `同步GitHub仓库：${repository.owner}/${repository.name}`,
        summary: `本次获取${events.length}条代码记录`,
        uniqueKey: `github-repository:${repositoryId}:sync:${lease.version}`,
        auditSource: "github_sync",
      });
      return { ok: true, eventCount: events.length, completedAt };
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 500) : "GitHub 同步失败";
    githubSyncTransaction(true, store => {
      if (!ownsClaim(store)) throw superseded();
      store.fail(repositoryId, message);
    });
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "BAD_GATEWAY", message });
  }
}
