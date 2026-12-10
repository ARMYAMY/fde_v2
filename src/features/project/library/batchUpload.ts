import { createBusinessId } from "@/lib/businessId";
import { libraryFileLimit } from "@contracts/libraryUpload";
import type { LibraryOperation } from "@contracts/libraryBatchUpload";

export type BatchItem = {
  id: string; file: File; stage: string; occurredAt: string;
  state: "waiting" | "uploading" | "saved" | "failed" | "unknown";
  message?: string; sourceDocumentId?: number;
};
export function selectBatchFile(file: File, stage: string): BatchItem {
  return { id: createBusinessId(), file, stage, occurredAt: new Date().toISOString(), state: "waiting" };
}
async function requestJson(url: string, init?: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    // A gateway may reject the upload before the application can return JSON.
    const body = await response.json().catch(() => null);
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}
async function lookup(projectId: number, id: string) {
  const { response, body } = await requestJson(`/api/project-files/uploads/${id}?projectId=${projectId}`);
  if (!response.ok) throw Error("无法核对上传结果，请确认权限或网络后重试查询");
  if (!body || !Object.hasOwn(body, "operation")) throw Error("上传结果尚未确认");
  return body.operation as LibraryOperation | null;
}
function confirmed(item: BatchItem, operation: LibraryOperation): BatchItem {
  if (operation.operationId !== item.id) throw Error("上传回执不匹配");
  if (operation.state === "saved" && Number.isSafeInteger(operation.sourceDocumentId))
    return { ...item, state: "saved", sourceDocumentId: operation.sourceDocumentId,
      message: operation.duplicate ? "相同内容已存在，保留原资料" : "已保存" };
  return { ...item, state: operation.state === "failed" ? "failed" : "unknown",
    message: operation.state === "failed" ? "未保存，可重试原操作" : "结果待确认，请稍后核对" };
}
export async function submitBatchItem(item: BatchItem, projectId: number, version: () => Promise<number>): Promise<BatchItem> {
  if (item.state === "saved") return item;
  let failureState: "unknown" | "failed" = item.state === "unknown" ? "unknown" : "failed";
  try {
    if (item.state === "unknown" || item.state === "failed") {
      const operation = await lookup(projectId, item.id);
      if (operation) {
        const receipt = confirmed(item, operation);
        if (receipt.state !== "failed") return receipt;
        failureState = "failed";
      }
      if (!operation && item.state === "unknown")
        return { ...item, state: "unknown", message: "尚无确定结果，请稍后核对；不会另建上传" };
    }
    const form = new FormData();
    form.set("file", item.file); form.set("projectId", String(projectId));
    form.set("title", item.file.name); form.set("materialStage", item.stage);
    form.set("operationId", item.id); form.set("occurredAt", item.occurredAt);
    form.set("expectedProjectVersion", String(await version()));
    failureState = "unknown";
    const { response, body: result } = await requestJson("/api/project-files/upload", { method: "POST", body: form })
      .catch(() => ({ response: null, body: null }));
    if (!response) return reconcile(item, projectId);
    if (response.ok && result?.operationId === item.id && Number.isSafeInteger(result.item?.id))
      return { ...item, state: "saved", sourceDocumentId: result.item.id,
        message: result.duplicate ? "相同内容已存在，保留原资料" : "已保存" };
    const detail = typeof result?.error === "string" ? result.error : undefined;
    if ([400,401,403,404,412,413,415,507].includes(response.status)) {
      const fallback = response.status === 413
        ? `上传请求超过大小限制，单文件最大 ${libraryFileLimit / 1024 ** 2} MiB`
        : "文件未保存，请检查文件、权限与容量";
      return { ...item, state: "failed", message: detail || fallback };
    }
    const checked = await reconcile(item, projectId);
    return { ...checked, message: checked.state === "saved" ? checked.message : detail || checked.message };
  } catch (error) {
    return { ...item, state: failureState,
      message: error instanceof Error ? error.message : "结果待确认" };
  }
}
async function reconcile(item: BatchItem, projectId: number): Promise<BatchItem> {
  try {
    const operation = await lookup(projectId, item.id);
    if (operation) return confirmed(item, operation);
  } catch { /* Permission loss and transport errors cannot prove non-commit. */ }
  return { ...item, state: "unknown", message: "结果待确认，请核对原操作" };
}
