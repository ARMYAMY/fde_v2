import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { auditLogs, projectEvents, projects } from "@db/schema";
import {
  getActiveMembership,
  getProjectRow,
} from "../repositories/projectRepository";
import { getDb, type AppTransaction } from "../queries/connection";
import {
  canEditProject,
  canManageProject,
  type ProjectActor,
} from "./projectPolicy";
import { enqueueDomainEvent } from "./domainOutbox";

export async function requireProjectAccess(
  actor: ProjectActor,
  projectId: number,
  mode: "read" | "edit" | "manage"
) {
  const project = await getProjectRow(actor, projectId);
  if (!project)
    throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership =
    actor.role === "admin"
      ? null
      : await getActiveMembership(projectId, actor.id);
  if (mode === "edit" && !canEditProject(actor, project, membership)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目成员可以修改项目资料",
    });
  }
  if (mode === "manage" && !canManageProject(actor, project)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或管理员可以确认正式内容",
    });
  }
  return {
    project,
    membership,
    canReadRaw: actor.role === "admin" || membership !== null,
  };
}

export function writeMemoryChange(
  tx: AppTransaction,
  input: {
    project: typeof projects.$inferSelect;
    actorId: number;
    entityType: string;
    entityId: number;
    action: string;
    eventType: string;
    actionType?: string;
    importance?: "key" | "normal" | "detail";
    batchKey?: string | null;
    metadata?: Record<string, unknown> | null;
    title: string;
    summary?: string | null;
    occurredAt?: Date;
    uniqueKey: string;
    beforeJson?: Record<string, unknown> | null;
    afterJson?: Record<string, unknown> | null;
    auditSource?: "human" | "ai_accept" | "github_sync" | "system_job";
    projectPatch?: Partial<
      Pick<
        typeof projects.$inferInsert,
        "background" | "objective" | "scope" | "acceptance" | "currentSituation"
      >
    >;
  }
) {
  const nextRevision = input.project.memoryRevision + 1;
  const updated = tx
    .update(projects)
    .set({
      ...(input.projectPatch ?? {}),
      version: sql`${projects.version} + 1`,
      memoryRevision: sql`${projects.memoryRevision} + 1`,
      summaryStatus: "stale",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(projects.id, input.project.id),
        eq(projects.version, input.project.version)
      )
    )
    .run();
  if (updated.changes !== 1) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目内容已被其他人更新，请刷新后重试",
    });
  }
  tx.insert(auditLogs)
    .values({
      actorUserId: input.actorId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      beforeJson: input.beforeJson ?? null,
      afterJson: input.afterJson ?? null,
      source: input.auditSource ?? "human",
    })
    .run();
  tx.insert(projectEvents)
    .values({
      projectId: input.project.id,
      eventType: input.eventType,
      title: input.title,
      summary: input.summary ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      targetType: input.entityType,
      targetId: input.entityId,
      actionType: input.actionType ?? input.action,
      importance: input.importance ?? inferImportance(input.action),
      batchKey: input.batchKey ?? null,
      metadataJson: input.metadata ?? null,
      uniqueKey: input.uniqueKey,
      createdBy: input.actorId,
    })
    .onConflictDoNothing()
    .run();
  enqueueDomainEvent(tx, {
    eventType: input.action,
    aggregateType: input.entityType,
    aggregateId: input.entityId,
    aggregateVersion: nextRevision,
    uniqueKey: `memory:${input.uniqueKey}`,
    payload: {
      projectId: input.project.id,
      entityId: input.entityId,
      memoryRevision: nextRevision,
    },
  });
  return nextRevision;
}

function inferImportance(action: string): "key" | "normal" | "detail" {
  if (
    /\.(confirmed|cancelled|superseded|rejected|status_changed|archived)$/.test(
      action
    )
  )
    return "key";
  if (
    /\.(source_linked|source_unlinked|option_created|option_updated|option_removed)$/.test(
      action
    )
  )
    return "detail";
  return "normal";
}

export function projectActor(user: { id: number; role: string }): ProjectActor {
  return { id: user.id, role: user.role };
}

export function activityBatchKey(
  projectId: number,
  actorId: number,
  activityId?: string | null
) {
  return activityId ? `${projectId}:${actorId}:${activityId}` : null;
}

export function database() {
  return getDb();
}
