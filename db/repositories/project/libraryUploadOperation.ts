import { eq } from "drizzle-orm";
import { projectEvents, sourceDocuments } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import { TRPCError } from "@trpc/server";

export type UploadReceipt = {
  fingerprint: string; state: "pending" | "saved" | "failed";
  token: string; sourceDocumentId?: number; duplicate?: boolean;
};
export const uploadOperationKey = (actor: number, id: string) => `library-upload:${actor}:${id}`;
export function uploadOperationStore(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    get: (key: string) => tx.select().from(projectEvents).where(eq(projectEvents.uniqueKey, key)).get(),
    source: (id: number) => tx.select().from(sourceDocuments).where(eq(sourceDocuments.id, id)).get(),
    begin(key: string, projectId: number, actorId: number, receipt: UploadReceipt) {
      tx.insert(projectEvents).values({ projectId, createdBy: actorId, uniqueKey: key,
        eventType: "source", actionType: "source.upload_operation", title: "资料上传操作",
        occurredAt: new Date(), metadataJson: receipt }).run();
    },
    set(key: string, receipt: UploadReceipt) {
      tx.update(projectEvents).set({ metadataJson: receipt,
        targetType: receipt.sourceDocumentId ? "source_document" : null,
        targetId: receipt.sourceDocumentId ?? null }).where(eq(projectEvents.uniqueKey, key)).run();
    },
  };
}
export function uploadOperationTransaction<T>(work: (store: ReturnType<typeof uploadOperationStore>) => T) {
  return getDb().transaction(tx => work(uploadOperationStore(tx)), { behavior: "immediate" });
}
export function finishUploadOperation(tx: AppTransaction, key: string, token: string, id: number, duplicate: boolean) {
  const store = uploadOperationStore(tx);
  const receipt = store.get(key)?.metadataJson as UploadReceipt | undefined;
  if (!receipt || receipt.state !== "pending" || receipt.token !== token)
    throw new TRPCError({ code: "CONFLICT", message: "上传操作已变化，请核对原结果" });
  store.set(key, { ...receipt, state: "saved", sourceDocumentId: id, duplicate });
}
