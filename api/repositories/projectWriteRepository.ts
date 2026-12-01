import { and, eq, sql } from "drizzle-orm";
import { auditLogs, projectEvents, projects, projectStateHistory } from "@db/schema";
import { getDb } from "../queries/connection";

export type ProjectWriteTransaction = Parameters<
  Parameters<ReturnType<typeof getDb>["transaction"]>[0]
>[0];

export type ProjectFieldChanges = Partial<Pick<
  typeof projects.$inferSelect,
  "name" | "background" | "objective" | "scope" | "acceptance" | "currentSituation" |
  "accessLevel" | "riskLevel" | "startAt" | "dueAt"
>>;

/** The callback stays synchronous so every write shares one SQLite transaction. */
export function withProjectWriteTransaction<T>(write: (tx: ProjectWriteTransaction) => T): T {
  return getDb().transaction(write);
}

export function updateProjectFields(
  tx: ProjectWriteTransaction,
  projectId: number,
  expectedVersion: number,
  changes: ProjectFieldChanges,
  now: Date
) {
  return tx
    .update(projects)
    .set({
      ...changes,
      version: sql`${projects.version} + 1`,
      memoryRevision: sql`${projects.memoryRevision} + 1`,
      summaryStatus: "stale",
      updatedAt: now,
    })
    .where(and(eq(projects.id, projectId), eq(projects.version, expectedVersion)))
    .run();
}

export function writeAudit(
  tx: ProjectWriteTransaction,
  actorId: number,
  entityType: string,
  entityId: number,
  action: string,
  beforeJson: Record<string, unknown> | null,
  afterJson: Record<string, unknown> | null
) {
  tx.insert(auditLogs)
    .values({
      actorUserId: actorId,
      entityType,
      entityId,
      action,
      beforeJson,
      afterJson,
      source: "human",
    })
    .run();
}

export function writeStateHistory(
  tx: ProjectWriteTransaction,
  projectId: number,
  changeType: string,
  actorId: number,
  beforeJson: Record<string, unknown> | null,
  afterJson: Record<string, unknown> | null,
  reason?: string | null
) {
  const history = tx
    .insert(projectStateHistory)
    .values({
      projectId,
      changeType,
      changedBy: actorId,
      beforeJson,
      afterJson,
      reason,
    })
    .returning()
    .get();
  tx.insert(projectEvents)
    .values({
      projectId,
      eventType: "project_state",
      title: `项目变化：${changeType}`,
      summary: reason ?? null,
      occurredAt: history.createdAt ?? new Date(),
      sourceState: "human",
      targetType: "project",
      targetId: projectId,
      actionType: `project.${changeType}`,
      importance: "key",
      uniqueKey: `project_state_history:${history.id}`,
      createdBy: actorId,
    })
    .onConflictDoNothing()
    .run();
}
