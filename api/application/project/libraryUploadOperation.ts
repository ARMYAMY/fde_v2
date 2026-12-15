import { verifyExistingOriginal } from "../../core/project/storeLibraryOriginal";
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { isLibrarySourceActive } from "../../../domain/project/libraryAvailability";
import { uploadOperationTransaction, uploadOperationKey } from "../../../db/repositories/project/libraryUploadOperation";
import type { UploadReceipt, uploadOperationStore } from "../../../db/repositories/project/libraryUploadOperation";
import { requireRiskProject } from "./riskAccess";
import type { LibraryOperation } from "../../../contracts/libraryBatchUpload";

type OperationStore = ReturnType<typeof uploadOperationStore>;
type UploadedItem = NonNullable<ReturnType<OperationStore["source"]>>;

function unavailable() {
  return new TRPCError({ code: "CONFLICT", message: "原上传已保存，但资料当前不可用" });
}

function operationState(store: OperationStore, actor: ProjectActor, projectId: number, operationId: string) {
  const { project } = requireRiskProject(store.access, actor, projectId, "edit");
  const key = uploadOperationKey(actor.id, operationId);
  const event = store.get(key);
  if (event && (event.projectId !== projectId || event.createdBy !== actor.id))
    throw new TRPCError({ code: "CONFLICT", message: "上传编号不属于当前项目或账号" });
  const receipt = event?.metadataJson as UploadReceipt | undefined;
  const item = receipt?.state === "saved" ? store.source(receipt.sourceDocumentId!) : undefined;
  if (receipt?.state === "saved" && (!item || item.projectId !== projectId || !isLibrarySourceActive(item) || !item.storageKey))
    throw unavailable();
  return { key, projectVersion: project.version, receipt, item };
}

export function beginLibraryOperation(actor: ProjectActor, projectId: number, operationId: string, fingerprint: string) {
  return uploadOperationTransaction(store => {
    const { key, receipt, item } = operationState(store, actor, projectId, operationId);
    if (receipt && receipt.fingerprint !== fingerprint)
      throw new TRPCError({ code: "CONFLICT", message: "同一上传编号不能混用项目、文件或资料参数" });
    if (receipt && item) return { key, token: receipt.token, replay: item };
    if (receipt?.state === "pending")
      throw new TRPCError({ code: "CONFLICT", message: "上传结果待确认，请核对原操作，勿重复创建" });
    const next: UploadReceipt = { fingerprint, token: randomUUID(), state: "pending" };
    if (receipt) store.set(key, next); else store.begin(key, projectId, actor.id, next);
    return { key, token: next.token, replay: null };
  });
}
export function failLibraryOperation(key: string, token: string) {
  uploadOperationTransaction(store => {
    const receipt = store.get(key)?.metadataJson as UploadReceipt | undefined;
    if (receipt?.state === "pending" && receipt.token === token)
      store.set(key, { ...receipt, state: "failed" });
  });
}
// The disk read runs outside SQLite. Only return the row and project revision
// observed after verifying the same actor, operation and registered original again.
export async function verifySavedUpload(
  actor: ProjectActor, projectId: number, operationId: string, root: string,
  binding: Pick<UploadReceipt, "token" | "fingerprint">, original: UploadedItem, expectedHash: string | null,
) {
  if (!original.storageKey || !expectedHash || original.fileSha256 !== expectedHash) throw unavailable();
  await verifyExistingOriginal(root, original.storageKey, expectedHash);
  return uploadOperationTransaction(store => {
    const { item, receipt, projectVersion } = operationState(store, actor, projectId, operationId);
    if (!receipt || receipt.state !== "saved" || receipt.token !== binding.token ||
        receipt.fingerprint !== binding.fingerprint || !item || item.id !== original.id ||
        item.storageKey !== original.storageKey || item.fileSha256 !== expectedHash ||
        item.fileSize !== original.fileSize || item.originalFileName !== original.originalFileName ||
        item.mimeType !== original.mimeType) throw unavailable();
    return { item, receipt, projectVersion };
  });
}

export async function readLibraryOperation(actor: ProjectActor, projectId: number, operationId: string, root: string): Promise<LibraryOperation | null> {
  const { item, receipt } = uploadOperationTransaction(store => operationState(store, actor, projectId, operationId));
  if (!receipt) return null;
  const current = item
    ? (await verifySavedUpload(actor, projectId, operationId, root, receipt, item, item.fileSha256)).receipt
    : receipt;
  return { operationId, state: current.state, sourceDocumentId: current.sourceDocumentId, duplicate: current.duplicate };
}
