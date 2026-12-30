import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { sourceDocuments, projects, users, projectEvents } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import { getCatalogMember } from "./catalogRepository";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import type { ProjectActor } from "../../../domain/project/access";
export type MetadataPatch = Partial<Pick<typeof sourceDocuments.$inferInsert, "title" | "materialStage" | "summary" | "occurredAt">>;
function operations(tx: AppTransaction) {
  return {
    account: (id: number) => tx.select({
      id: users.id, status: users.status, role: users.role, mustChangePassword: users.mustChangePassword,
    }).from(users).where(eq(users.id,id)).get(),
    project: (actor: ProjectActor, id: number) => tx.select().from(projects).where(and(eq(projects.id,id),projectScope(actor))).get(),
    member: (projectId: number, userId: number) => getCatalogMember(tx,projectId,userId),
    source: (id: number, projectId?: number) => tx.select().from(sourceDocuments).where(and(
      eq(sourceDocuments.id, id),
      projectId === undefined ? undefined : eq(sourceDocuments.projectId, projectId)
    )).get(),
    metadataReceipt: (key: string) => tx.select({
      projectId: projectEvents.projectId, actorId: projectEvents.createdBy,
      targetId: projectEvents.targetId, action: projectEvents.actionType, data: projectEvents.metadataJson,
    }).from(projectEvents).where(eq(projectEvents.uniqueKey, key)).get(),
    activeNames: (projectId: number) => tx.select({
      id: sourceDocuments.id, title: sourceDocuments.title, originalFileName: sourceDocuments.originalFileName,
    }).from(sourceDocuments).where(and(
      eq(sourceDocuments.projectId, projectId), isNull(sourceDocuments.archivedAt)
    )).all(),
    list: (projectId: number, archived = false) => tx.select().from(sourceDocuments).where(and(
      eq(sourceDocuments.projectId,projectId),
      archived ? sql`coalesce((
        SELECT e.action_type FROM project_events e
        WHERE e.project_id=${sourceDocuments.projectId} AND e.batch_key='library-recycle:file:' || ${sourceDocuments.id}
          AND e.action_type IN ('library.recycled','library.restored')
        ORDER BY e.id DESC LIMIT 1
      ), '') <> 'library.recycled'` : isNull(sourceDocuments.archivedAt)
    )).orderBy(desc(sourceDocuments.occurredAt),desc(sourceDocuments.id)).all(),
    update: (id: number, version: number, patch: MetadataPatch) => tx.update(sourceDocuments).set({...patch,version:sql`${sourceDocuments.version} + 1`,updatedAt:new Date()}).where(and(eq(sourceDocuments.id,id),eq(sourceDocuments.version,version),isNull(sourceDocuments.archivedAt))).returning().get(),
    record: (input: Parameters<typeof writeMemoryChange>[1]) => writeMemoryChange(tx,input),
  };
}
export function libraryMetadataTransaction<T>(work: (store: ReturnType<typeof operations>) => T) {
  return getDb().transaction(tx => work(operations(tx)), {behavior:"immediate"});
}
export type LibraryMetadataStore = ReturnType<typeof operations>;
