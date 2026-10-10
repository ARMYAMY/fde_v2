import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { auditLogs, projectEvents, projects } from "@db/schema";
import { getActiveMembership, getProjectRow } from "../repositories/projectRepository";
import { getDb, type AppTransaction } from "../queries/connection";
import { canEditProject, canManageProject, type ProjectActor } from "./projectPolicy";
import { enqueueDomainEvent } from "./domainOutbox";

export async function requireProjectAccess(actor: ProjectActor, projectId: number, mode: "read" | "edit" | "manage") {
  const project = await getProjectRow(actor, projectId);
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership = actor.role === "admin" ? null : await getActiveMembership(projectId, actor.id);
  if (mode === "edit" && !canEditProject(actor, project, membership)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有项目成员可以修改项目资料" });
  }
  if (mode === "manage" && !canManageProject(actor, project)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有项目负责人或管理员可以确认正式内容" });
  }
  return { project, membership, canReadRaw: actor.role === "admin" || membership !== null };
}

export function writeMemoryChange(tx: AppTransaction, input: {
  project: typeof projects.$inferSelect;
  actorId: number;
  entityType: string;
  entityId: number;
  action: string;
  eventType: string;
  title: string;
  summary?: string | null;
  occurredAt?: Date;
  uniqueKey: string;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
}) {
  const nextRevision = input.project.memoryRevision + 1;
  const updated = tx.update(projects).set({
    version: sql`${projects.version} + 1`,
    memoryRevision: sql`${projects.memoryRevision} + 1`,
    summaryStatus: "stale",
    updatedAt: new Date(),
  }).where(and(eq(projects.id, input.project.id), eq(projects.version, input.project.version))).run();
  if (updated.changes !== 1) {
    throw new TRPCError({ code: "CONFLICT", message: "项目内容已被其他人更新，请刷新后重试" });
  }
  tx.insert(auditLogs).values({
    actorUserId: input.actorId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    beforeJson: input.beforeJson ?? null,
    afterJson: input.afterJson ?? null,
    source: "human",
  }).run();
  tx.insert(projectEvents).values({
    projectId: input.project.id,
    eventType: input.eventType,
    title: input.title,
    summary: input.summary ?? null,
    occurredAt: input.occurredAt ?? new Date(),
    targetType: input.entityType,
    targetId: input.entityId,
    uniqueKey: input.uniqueKey,
    createdBy: input.actorId,
  }).onConflictDoNothing().run();
  enqueueDomainEvent(tx, {
    eventType: input.action,
    aggregateType: input.entityType,
    aggregateId: input.entityId,
    aggregateVersion: nextRevision,
    uniqueKey: `memory:${input.uniqueKey}`,
    payload: { projectId: input.project.id, entityId: input.entityId, memoryRevision: nextRevision },
  });
  return nextRevision;
}

export function projectActor(user: { id: number; role: string }): ProjectActor {
  return { id: user.id, role: user.role };
}

export function database() {
  return getDb();
}
