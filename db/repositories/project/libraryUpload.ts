import type { AppTransaction } from "../../../api/queries/connection";
import { hasPendingLibraryCleanup, readLibraryStorageUsage } from "./libraryCapacity";
import { libraryNameKey } from "../../../domain/project/libraryMetadata";
import { finishUploadOperation } from "./libraryUploadOperation";
import { and, eq, sql } from "drizzle-orm";
import { sourceDocuments, projects, users } from "../../schema";
import {
  database,
  writeMemoryChange,
} from "../../../api/services/projectMemoryAccess";
import { getCatalogMember } from "./catalogRepository";
import { projectScope } from "../../../api/repositories/accessScope";
import {
  canEditProject,
  type ProjectActor,
} from "../../../domain/project/access";
import { TRPCError } from "@trpc/server";
import { withinLibraryCapacity } from "../../../contracts/libraryUpload";

export type UploadRow = Pick<
  typeof sourceDocuments.$inferInsert,
  | "projectId"
  | "title"
  | "occurredAt"
  | "summary"
  | "materialStage"
  | "originalFileName"
  | "fileSize"
  | "fileSha256"
  | "mimeType"
  | "replacesSourceDocumentId"
>;

type Revalidate = (account: { role: string; mustChangePassword: boolean }) => true;

export function registerOriginal(
  actor: ProjectActor,
  row: UploadRow,
  expectedVersion: number,
  storageKey: string,
  operationId: string,
  receipt?: { key: string; token: string },
  revalidate?: Revalidate
) {
  return database().transaction(
    tx => registerOriginalIn(tx, actor, row, expectedVersion, storageKey, operationId, receipt, revalidate),
    { behavior: "immediate" }
  );
}

// No file I/O, no nested transaction. The caller controls rollback of all selected items.
export function registerOriginalIn(
  tx: AppTransaction,
  actor: ProjectActor,
  row: UploadRow,
  expectedVersion: number,
  storageKey: string,
  operationId: string,
  receipt?: { key: string; token: string },
  revalidate?: Revalidate
) {
  const user = tx.select().from(users).where(eq(users.id, actor.id)).get();
  if (user?.status !== "approved")
    throw new TRPCError({ code: "FORBIDDEN" });
  revalidate?.({ role: user.role, mustChangePassword: user.mustChangePassword });
  const project = tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, row.projectId), projectScope(user)))
    .get();
  if (!project) throw new TRPCError({ code: "NOT_FOUND" });
  if (
    !canEditProject(
      user,
      project,
      getCatalogMember(tx, project.id, user.id) ?? null
    )
  )
    throw new TRPCError({ code: "FORBIDDEN" });
  if (
    row.replacesSourceDocumentId &&
    !tx
      .select({ id: sourceDocuments.id })
      .from(sourceDocuments)
      .where(
        and(
          eq(sourceDocuments.projectId, project.id),
          eq(sourceDocuments.id, row.replacesSourceDocumentId)
        )
      )
      .get()
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "原资料不属于此项目",
    });
  const duplicate = tx
    .select()
    .from(sourceDocuments)
    .where(
      and(
        eq(sourceDocuments.projectId, project.id),
        eq(sourceDocuments.fileSha256, row.fileSha256!)
      )
    )
    .get();
  // A matching persisted operation was already replayed before file I/O. A new MCP
  // operation must still match the project revision, even when the bytes already exist.
  // Web uploads and knowledge adoption retain their existing content deduplication rules.
  if (project.version !== expectedVersion && (revalidate || !duplicate))
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目已更新，请刷新后重试",
    });
  if (duplicate) {
    if (duplicate.archivedAt || !duplicate.storageKey)
      throw new TRPCError({
        code: "CONFLICT",
        message: "相同内容的资料不可用",
      });
    if (receipt) finishUploadOperation(tx, receipt.key, receipt.token, duplicate.id, true);
    return {
      item: duplicate,
      duplicate: true,
      projectVersion: project.version,
      operationId,
    };
  }
  const active = tx
    .select({ title: sourceDocuments.title, originalFileName: sourceDocuments.originalFileName })
    .from(sourceDocuments)
    .where(
      and(
        eq(sourceDocuments.projectId, project.id),
        sql`${sourceDocuments.archivedAt} IS NULL`
      )
    )
    .all();
  if (
    active.some(
      item =>
        libraryNameKey(item.title, item.originalFileName) === libraryNameKey(row.title, row.originalFileName)
    )
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "存在同名资料，请改名",
    });
  if (hasPendingLibraryCleanup(tx, storageKey))
    throw new TRPCError({code:"CONFLICT",message:"原件正在清理，请重新上传"});
  if (!withinLibraryCapacity(readLibraryStorageUsage(tx).usedBytes, row.fileSize!))
    throw new TRPCError({
      code: "PAYLOAD_TOO_LARGE",
      message: "资料总量超过100 GiB",
    });
  const item = tx
    .insert(sourceDocuments)
    .values({
      ...row,
      customerGroupId: project.customerGroupId,
      sourceType: "file",
      storageKey,
      createdBy: user.id,
    })
    .returning()
    .get();
  const memoryRevision = writeMemoryChange(tx, {
    project,
    actorId: user.id,
    entityType: "source_document",
    entityId: item.id,
    action: "source.file_uploaded",
    eventType: "source",
    title: "上传文件：" + item.title,
    summary: item.summary,
    occurredAt: item.occurredAt,
    uniqueKey: "source:" + item.id + ":v0",
    metadata: { operationId },
    afterJson: {
      id: item.id,
      fileName: item.originalFileName,
      fileSize: item.fileSize,
      sha256: item.fileSha256,
    },
  });
  if (receipt) finishUploadOperation(tx, receipt.key, receipt.token, item.id, false);
  return {
    item,
    duplicate: false,
    operationId,
    projectVersion: project.version + 1,
    memoryRevision,
  };
}
