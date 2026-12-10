import { verifyExistingOriginal } from "../../core/project/storeLibraryOriginal";
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { uploadOperationTransaction, uploadOperationKey } from "../../../db/repositories/project/libraryUploadOperation";
import type { UploadReceipt } from "../../../db/repositories/project/libraryUploadOperation";
import { requireRiskProject } from "./riskAccess";
import type { LibraryOperation } from "../../../contracts/libraryBatchUpload";

export function beginLibraryOperation(actor: ProjectActor, projectId: number, operationId: string, fingerprint: string) {
  return uploadOperationTransaction(store => {
    const { project } = requireRiskProject(store.access, actor, projectId, "edit");
    const key = uploadOperationKey(actor.id, operationId);
    const event = store.get(key);
    const receipt = event?.metadataJson as UploadReceipt | undefined;
    if (event && (event.projectId !== projectId || receipt?.fingerprint !== fingerprint))
      throw new TRPCError({ code: "CONFLICT", message: "同一上传编号不能混用项目、文件或资料参数" });
    if (receipt?.state === "saved") {
      const item = store.source(receipt.sourceDocumentId!);
      if (!item || item.projectId !== projectId || item.archivedAt || !item.storageKey)
        throw new TRPCError({ code: "CONFLICT", message: "原上传已保存，但资料当前不可用" });
      return { key, token: receipt.token, replay: { item, duplicate: true, operationId, projectVersion: project.version } };
    }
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
export async function readLibraryOperation(actor: ProjectActor, projectId: number, operationId: string, root: string): Promise<LibraryOperation | null> {
  let original: { storageKey: string; hash: string } | undefined;
  const initial = read();
  if (!original) return initial;
  await verifyExistingOriginal(root, original.storageKey, original.hash);
  return read();
  function read(): LibraryOperation | null {
  return uploadOperationTransaction(store => {
    requireRiskProject(store.access, actor, projectId, "edit");
    const event = store.get(uploadOperationKey(actor.id, operationId));
    if (!event) return null;
    if (event.projectId !== projectId) throw new TRPCError({ code: "CONFLICT", message: "上传编号不属于此项目" });
    const receipt = event.metadataJson as UploadReceipt;
    if (receipt.state === "saved") {
      const item = store.source(receipt.sourceDocumentId!);
      if (!item || item.projectId !== projectId || item.archivedAt || !item.storageKey)
        throw new TRPCError({ code: "CONFLICT", message: "原上传已保存，但资料当前不可用" });
    }
    if (receipt.state === "saved") {
      const item = store.source(receipt.sourceDocumentId!)!;
      original = { storageKey: item.storageKey!, hash: item.fileSha256! };
    }
    return { operationId, state: receipt.state, sourceDocumentId: receipt.sourceDocumentId, duplicate: receipt.duplicate };
  });
}
}
