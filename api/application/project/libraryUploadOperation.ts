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

// Additional checks for an internally delivered file. The web caller uses the original session path.
export type LibraryUploadGuard = {
  fingerprint: string;
  sha256: string;
  fileSize: number;
  revalidate: (account?: { role: string; mustChangePassword: boolean }) => true;
};

function unavailable() {
  return new TRPCError({ code: "CONFLICT", message: "原上传已保存，但资料当前不可用" });
}

function operationState(store: OperationStore, actor: ProjectActor, projectId: number, operationId: string,
  revalidate?: LibraryUploadGuard["revalidate"]) {
  const reader = store.access;
  const account = reader.getAccount(actor.id);
  if (!account) throw new TRPCError({ code: "FORBIDDEN", message: "账号已不可用" });
  revalidate?.({ role: account.role, mustChangePassword: account.mustChangePassword });
  // The delivery check and existing project policy see the same account in this transaction.
  const { project } = requireRiskProject({
    ...reader, getAccount: id => id === actor.id ? account : undefined,
  }, actor, projectId, "edit");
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

export function beginLibraryOperation(actor: ProjectActor, projectId: number, operationId: string,
  fingerprint: string, revalidate?: LibraryUploadGuard["revalidate"]) {
  return uploadOperationTransaction(store => {
    const { key, receipt, item } = operationState(store, actor, projectId, operationId, revalidate);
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
  guard?: LibraryUploadGuard,
) {
  if (!original.storageKey || !expectedHash || original.fileSha256 !== expectedHash ||
      (guard && original.fileSize !== guard.fileSize)) throw unavailable();
  await verifyExistingOriginal(root, original.storageKey, expectedHash);
  return uploadOperationTransaction(store => {
    const { item, receipt, projectVersion } = operationState(store, actor, projectId, operationId, guard?.revalidate);
    if (!receipt || receipt.state !== "saved" || receipt.token !== binding.token ||
        receipt.fingerprint !== binding.fingerprint || !item || item.id !== original.id ||
        item.storageKey !== original.storageKey || item.fileSha256 !== expectedHash ||
        item.fileSize !== original.fileSize || item.originalFileName !== original.originalFileName ||
        item.mimeType !== original.mimeType) throw unavailable();
    return { item, receipt, projectVersion };
  });
}

export async function resolveLibraryOperation(actor: ProjectActor, projectId: number,
  operationId: string, root: string, guard?: LibraryUploadGuard) {
  const { item, receipt, projectVersion } = uploadOperationTransaction(store =>
    operationState(store, actor, projectId, operationId, guard?.revalidate));
  if (!receipt) return null;
  if (guard && receipt.fingerprint !== guard.fingerprint)
    throw new TRPCError({ code: "CONFLICT", message: "上传操作与原请求不一致" });
  return item
    ? verifySavedUpload(actor, projectId, operationId, root, receipt, item,
        guard?.sha256 ?? item.fileSha256, guard)
    : { item: undefined, receipt, projectVersion };
}

export async function readLibraryOperation(actor: ProjectActor, projectId: number, operationId: string, root: string): Promise<LibraryOperation | null> {
  const current = (await resolveLibraryOperation(actor, projectId, operationId, root))?.receipt;
  if (!current) return null;
  return { operationId, state: current.state, sourceDocumentId: current.sourceDocumentId, duplicate: current.duplicate };
}
