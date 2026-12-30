import { and, eq, sql } from "drizzle-orm";
import { auditLogs, projects, stages, users } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import {
  updateProjectFields, writeAudit, writeStateHistory, type ProjectFieldChanges,
} from "../../../api/repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../../api/services/domainOutbox";
import type { ProjectActor } from "../../../domain/project/access";
import { overviewSnapshot } from "../../../domain/project/overviewChanges";
import { getCatalogMember } from "./catalogRepository";
import {
  changeKeyItem, getKeyItemProject, getKeyItemRow, insertKeyItem, listKeyItemRows,
} from "./keyItemsRepository";

export type OverviewProject = typeof projects.$inferSelect;
export type OverviewPatch = ProjectFieldChanges & Partial<Pick<OverviewProject,
  "stageId" | "businessType" | "status" | "isBlocked" | "completedAt">>;
type Operation = {
  projectId: number;
  operationId: string;
  fingerprint: string;
  fields: readonly string[];
};

export function overviewStage(stageId: number, reader: Pick<AppTransaction, "select"> = getDb()) {
  return reader.select({ stageType: stages.stageType }).from(stages).where(eq(stages.id, stageId)).get();
}

function operations(tx: AppTransaction, operation?: Operation) {
  // The insert result below is only for this transaction. Retries always look
  // up the committed audit entry, even after a restart or a later edit.
  let written: typeof auditLogs.$inferSelect | undefined;
  return {
    account: (id: number) => tx.select({
      role: users.role, status: users.status, mustChangePassword: users.mustChangePassword,
    }).from(users).where(eq(users.id, id)).get(),
    readable: (actor: ProjectActor, id: number) => tx.select().from(projects)
      .where(and(eq(projects.id, id), projectScope(actor))).get(),
    membership: (id: number, userId: number) => getCatalogMember(tx, id, userId),
    stage: (id: number) => overviewStage(id, tx),
    project: (id: number) => getKeyItemProject(tx, id),
    update: (id: number, version: number, patch: OverviewPatch, now: Date) =>
      updateProjectFields(tx, id, version, patch, now).changes,
    items: (id: number) => listKeyItemRows(id, tx),
    item: (id: number, key: string) => getKeyItemRow(id, key, tx),
    insertItem: (input: Parameters<typeof insertKeyItem>[1], actorId: number) =>
      insertKeyItem(tx, input, actorId, new Date()),
    changeItem: (input: Parameters<typeof changeKeyItem>[1], actorId: number,
      changes: Parameters<typeof changeKeyItem>[4]) => changeKeyItem(tx, input, actorId, new Date(), changes),
    history: (id: number, change: string, actorId: number, before: Record<string, unknown>,
      after: Record<string, unknown>, reason?: string) =>
      writeStateHistory(tx, id, change, actorId, before, after, reason),
    enqueue: (event: Parameters<typeof enqueueDomainEvent>[1]) => enqueueDomainEvent(tx, event),
    audit(actorId: number, entityType: "project" | "project_key_item", entityId: number, action: string,
      before: Record<string, unknown> | null, after: Record<string, unknown>) {
      if (!operation) return writeAudit(tx, actorId, entityType, entityId, action, before, after);

      // Persist only the affected values. Re-read SQLite's actual version and
      // timestamp precision instead of returning the legacy in-memory snapshot.
      const { projectId, operationId, fingerprint, fields } = operation;
      const project = getKeyItemProject(tx, projectId);
      const saved = entityType === "project" ? project : after;
      if (!project || !saved) throw new Error("无法核对项目写入结果");
      written = tx.insert(auditLogs).values({
        actorUserId: actorId, entityType, entityId, action, source: "agent",
        beforeJson: before && overviewSnapshot(before, fields),
        afterJson: {
          ...overviewSnapshot(saved, fields),
          mcpOverview: { projectId, operationId, fingerprint, projectVersion: project.version },
        },
      }).returning().get();
    },
    written: () => written,
    // An operation UUID cannot be redirected to another account or project.
    // Probe identity first so a collision never fetches another project's text.
    receipt(projectId: number, actorId: number, operationId: string) {
      const match = tx.select({
        id: auditLogs.id,
        sameScope: sql<number>`${auditLogs.actorUserId} = ${actorId} AND
          json_extract(${auditLogs.afterJson}, '$.mcpOverview.projectId') = ${projectId}`,
      }).from(auditLogs).where(and(
        eq(auditLogs.source, "agent"),
        sql`${auditLogs.entityType} IN ('project', 'project_key_item')`,
        sql`CASE WHEN json_valid(${auditLogs.afterJson}) THEN
          json_extract(${auditLogs.afterJson}, '$.mcpOverview.operationId') END = ${operationId}`,
      )).get();
      if (!match) return undefined;
      if (!match.sameScope) return null;
      return tx.select().from(auditLogs).where(eq(auditLogs.id, match.id)).get() ?? null;
    },
  };
}

export type OverviewStore = ReturnType<typeof operations>;

// Acquire the SQLite write lock before checking authority, replay and version.
// Ordinary workbench operations keep their existing deferred transactions.
export function overviewTransaction<T>(run: (store: OverviewStore) => T, operation?: Operation): T {
  return getDb().transaction(tx => run(operations(tx, operation)),
    { behavior: operation ? "immediate" : "deferred" });
}
