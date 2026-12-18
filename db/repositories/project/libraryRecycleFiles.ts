import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { sourceDocuments } from "../../schema";
import type { AppTransaction } from "../../../api/queries/connection";
import {
  requireVerifiedOriginal,
  type VerifiedRestoreOriginal,
} from "../../../api/core/project/verifyRestoreOriginal";
import { isLibrarySourceActive } from "../../../domain/project/libraryAvailability";
import {
  libraryDisplayName,
  libraryNameKey,
} from "../../../domain/project/libraryMetadata";

type FileRow = typeof sourceDocuments.$inferSelect;

function registeredOriginal(row: FileRow) {
  if (row.storageKey)
    return {
      storageKey: row.storageKey,
      fileSize: row.fileSize,
      fileSha256: row.fileSha256,
    };
  if (
    row.originalFileName !== null ||
    row.fileSha256 !== null ||
    row.fileSize !== null ||
    row.mimeType !== null ||
    row.sourceType === "file" ||
    row.sourceType === "upload"
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "原文件关联缺失，请联系项目负责人",
    });
  return null; // Historical text and URL records have no registered original.
}

function versionConflict() {
  return new TRPCError({
    code: "CONFLICT",
    message: "资料已变更，请刷新后重新确认",
  });
}

export function createRecycleFileStore(tx: AppTransaction, projectId: number) {
  function get(id: string, expectedVersion: number) {
    const row = tx
      .select()
      .from(sourceDocuments)
      .where(
        and(
          eq(sourceDocuments.id, Number(id)),
          eq(sourceDocuments.projectId, projectId)
        )
      )
      .get();
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "资料不存在" });
    if (row.version !== expectedVersion) throw versionConflict();
    return row;
  }

  return {
    readVersion(id: string) {
      return tx
        .select({ version: sourceDocuments.version })
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.id, Number(id)),
            eq(sourceDocuments.projectId, projectId)
          )
        )
        .get()?.version;
    },
    restoreOriginal(id: string, expectedVersion: number) {
      return registeredOriginal(get(id, expectedVersion));
    },
    change(
      id: string,
      expectedVersion: number,
      action: "recycle" | "restore",
      proof?: VerifiedRestoreOriginal | null
    ) {
      const row = get(id, expectedVersion);
      const restore = action === "restore";
      if (restore === isLibrarySourceActive(row)) throw versionConflict();
      if (restore) {
        requireVerifiedOriginal(registeredOriginal(row), proof);
        const others = tx
          .select({
            title: sourceDocuments.title,
            original: sourceDocuments.originalFileName,
          })
          .from(sourceDocuments)
          .where(
            and(
              eq(sourceDocuments.projectId, projectId),
              ne(sourceDocuments.id, row.id),
              isNull(sourceDocuments.archivedAt)
            )
          )
          .all();
        const key = libraryNameKey(row.title, row.originalFileName);
        if (
          others.some(
            other => libraryNameKey(other.title, other.original) === key
          )
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "项目中已有同名资料，请先处理名称冲突再恢复",
          });
      }
      const now = new Date();
      const updated = tx
        .update(sourceDocuments)
        .set({
          version: expectedVersion + 1,
          updatedAt: now,
          archivedAt: restore ? null : now,
        })
        .where(
          and(
            eq(sourceDocuments.projectId, projectId),
            eq(sourceDocuments.id, row.id),
            eq(sourceDocuments.version, expectedVersion),
            restore
              ? isNotNull(sourceDocuments.archivedAt)
              : isNull(sourceDocuments.archivedAt)
          )
        )
        .returning({ version: sourceDocuments.version })
        .get();
      if (!updated) throw versionConflict();
      return {
        name: libraryDisplayName(row.title, row.originalFileName),
        version: updated.version,
      };
    },
  };
}
