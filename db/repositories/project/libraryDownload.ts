import { eq } from "drizzle-orm";
import { sourceDocuments } from "../../schema";
import { getDb } from "../../../api/queries/connection";

export function findLibraryOriginal(id: number) {
  return getDb()
    .select({
      id: sourceDocuments.id,
      version: sourceDocuments.version,
      projectId: sourceDocuments.projectId,
      storageKey: sourceDocuments.storageKey,
      originalFileName: sourceDocuments.originalFileName,
      mimeType: sourceDocuments.mimeType,
      fileSize: sourceDocuments.fileSize,
      fileSha256: sourceDocuments.fileSha256,
      archivedAt: sourceDocuments.archivedAt,
    })
    .from(sourceDocuments)
    .where(eq(sourceDocuments.id, id))
    .get();
}
