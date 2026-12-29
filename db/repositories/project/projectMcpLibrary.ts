import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { GetProjectFileInput, ListProjectFilesInput } from "@contracts/projectMcpLibrary";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import type { ProjectActor } from "../../../domain/project/access";
import { isLibrarySourceActive } from "../../../domain/project/libraryAvailability";
import { libraryCounts } from "../../../domain/project/libraryMetadata";
import { fileInfo, readingMethod } from "../../../domain/project/projectMcpLibrary";
import {
  projectMembers, projects, sourceDocuments as source,
  sourceDocumentExtractions as extraction, users,
} from "../../schema";
import { getCatalogMember } from "./catalogRepository";

function account(db: AppTransaction, actor: ProjectActor) {
  return db.select({ id: users.id, role: users.role, tokenVersion: users.tokenVersion }).from(users)
    .where(and(eq(users.id, actor.id), eq(users.role, actor.role),
      eq(users.status, "approved"), eq(users.mustChangePassword, false))).get();
}

// Same visibility as listSources. A project read grant does not confer membership.
function access(tx: AppTransaction, actor: ProjectActor, projectId: number) {
  const current = account(tx, actor);
  if (!current) return null;
  const project = tx.select({ name: projects.name }).from(projects)
    .where(and(eq(projects.id, projectId), projectScope(current))).get();
  if (!project) return null;
  const canReadRaw = current.role === "admin" || !!getCatalogMember(tx, projectId, current.id);
  return { current, canReadRaw, projectName: project.name };
}

function metadata(tx: AppTransaction) {
  return tx.select({
    id: source.id, projectId: source.projectId, title: source.title,
    originalFileName: source.originalFileName, materialStage: source.materialStage,
    fileSize: source.fileSize, createdAt: source.createdAt, occurredAt: source.occurredAt,
    archivedAt: source.archivedAt,
    uploader: sql<string | null>`coalesce(nullif(${users.displayName}, ''), ${users.username})`,
  }).from(source)
    .leftJoin(projectMembers, and(eq(projectMembers.projectId, source.projectId),
      eq(projectMembers.userId, source.createdBy), isNull(projectMembers.leftAt)))
    .leftJoin(users, eq(users.id, projectMembers.userId));
}

export function readMcpLibraryPage(actor: ProjectActor, input: ListProjectFilesInput) {
  const { projectId, limit, format, stage } = input;
  const search = input.search?.toLowerCase();
  return getDb().transaction(tx => {
    const scope = access(tx, actor, projectId);
    if (!scope) return null;
    const active = and(eq(source.projectId, projectId), isNull(source.archivedAt));
    const counts = libraryCounts(tx.select({ materialStage: source.materialStage })
      .from(source).where(active).all());

    // Filter on the same displayed name and normalized stage as the workbench.
    // Scan bounded batches even when a sparse filter matches no files.
    const items: ReturnType<typeof fileInfo>[] = [];
    let cursor: number | undefined = input.cursor;
    const batch = search || format || stage ? 100 : limit + 1;
    while (items.length <= limit) {
      const rows = metadata(tx).where(and(active, cursor ? lt(source.id, cursor) : undefined))
        .orderBy(desc(source.id)).limit(batch).all();
      for (const row of rows) {
        const item = fileInfo(row, scope.canReadRaw);
        if ((format && item.format !== format) || (stage && item.stage !== stage) ||
            (search && !item.name.toLowerCase().includes(search))) continue;
        items.push(item);
        if (items.length > limit) break;
      }
      if (rows.length < batch) break;
      cursor = rows[rows.length - 1].id;
    }
    return { projectId, counts, items: items.slice(0, limit),
      nextCursor: items.length > limit ? items[limit - 1].sourceDocumentId : null };
  });
}

export function readMcpLibraryFile(actor: ProjectActor, input: GetProjectFileInput, withBody: boolean) {
  const { projectId, sourceDocumentId } = input;
  return getDb().transaction(tx => {
    const scope = access(tx, actor, projectId);
    if (!scope) return null;
    const identity = and(eq(source.projectId, projectId), eq(source.id, sourceDocumentId));
    const row = metadata(tx).where(identity).get();
    if (!row || !isLibrarySourceActive(row)) return null;
    const info = { ...fileInfo(row, scope.canReadRaw), projectName: scope.projectName };
    if (!scope.canReadRaw) return { info, method: "metadata_only" as const };

    const file = tx.select({
      version: source.version, sourceType: source.sourceType, mimeType: source.mimeType,
      storageKey: source.storageKey, fileSha256: source.fileSha256,
      hasText: sql`coalesce(length(${source.contentText}), 0) > 0`.mapWith(Boolean),
    }).from(source).where(identity).get()!;
    // Never fall back to an older extraction if the latest is pending, failed or stale.
    const latest = tx.select({
      id: extraction.id, version: extraction.version, status: extraction.status,
      fileSha256: extraction.fileSha256, requiresReview: extraction.requiresReview,
      hasText: sql`coalesce(length(${extraction.contentText}), 0) > 0`.mapWith(Boolean),
    }).from(extraction).where(eq(extraction.sourceDocumentId, sourceDocumentId))
      .orderBy(desc(extraction.version)).limit(1).get();
    const method = readingMethod({ ...file, originalFileName: row.originalFileName }, info.format, latest);
    const body = withBody && method === "history"
      ? tx.select({ text: source.contentText }).from(source).where(identity).get()
      : withBody && method === "extraction" && latest
        ? tx.select({ text: extraction.contentText, locatorJson: extraction.locatorJson })
          .from(extraction).where(eq(extraction.id, latest.id)).get()
        : undefined;
    return { info, method, file, current: scope.current, text: body?.text,
      extractionVersion: method === "extraction" ? latest?.version : undefined,
      locators: body && "locatorJson" in body ? body.locatorJson : undefined };
  });
}

export function refreshLibraryActor(actor: ProjectActor, tokenVersion: number) {
  return getDb().transaction(tx => {
    const current = account(tx, actor);
    return current?.tokenVersion === tokenVersion ? current : null;
  });
}
