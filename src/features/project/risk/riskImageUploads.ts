import type { RiskImageResult } from "@contracts/projectRiskImages";
import { riskImageLimits, RiskImageOperation } from "@contracts/projectRiskImages";

export type ImageUploadReceipt = { key: string; name: string; retry?: "rejected" | "uncertain"; dismissed?: boolean };
export function riskImageSizeError(file: Pick<File, "size">) {
  if (file.size === 0) return "文件为空，请重新选择图片";
  if (file.size > riskImageLimits.fileBytes) return "图片超过10MB，请选择不超过10MB的图片";
}

export class RiskImageHttpError extends Error {
  readonly uncertain: boolean;
  readonly rejectedUpload: boolean;
  constructor(message: string, url: string, uncertain = false) {
    super(message);
    this.uncertain = uncertain;
    this.rejectedUpload = !uncertain && url.endsWith("/uploads");
  }
}
export async function riskImageRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", ...init });
  let result;
  try { result = await response.json(); }
  catch (error) {
    if (!response.ok) {
      const step = url.endsWith("/uploads") ? "图片上传" : url.includes("/operations/") ? "图片操作核对" : "图片请求";
      throw new RiskImageHttpError(`${step}失败（HTTP ${response.status}），请重试`, url, response.status >= 500);
    }
    throw Error("图片请求返回的内容无法识别，请核对原操作", { cause: error });
  }
  if (!response.ok) throw new RiskImageHttpError(typeof result?.error === "string" ? result.error : `图片操作失败（HTTP ${response.status}），请重试`, url);
  return result as T;
}
// A failed read must never become an empty list in a read-modify-write operation.
function loadReceipts(storageKey: string): ImageUploadReceipt[] {
  const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(saved)) throw Error("无法读取上传记录");
  const receipts = new Map<string, ImageUploadReceipt>();
  for (const item of saved) {
    if (typeof item?.name !== "string" || !RiskImageOperation.shape.key.safeParse(item.key).success) continue;
    receipts.set(item.key, item);
  }
  return [...receipts.values()].slice(-20);
}
export function readImageUploadReceipts(storageKey: string): ImageUploadReceipt[] {
  try { return loadReceipts(storageKey); }
  catch { return []; }
}
export function rememberImageUploads(storageKey: string, batch: ImageUploadReceipt[]) {
  const previous = loadReceipts(storageKey);
  const keys = new Set(batch.map(item => item.key));
  localStorage.setItem(storageKey, JSON.stringify([...previous.filter(item => !keys.has(item.key)),
    ...batch.map(({ key, name }) => ({ key, name }))].slice(-20)));
}
// A local dismissal never abandons a server upload. Uncertain keys remain available for read-only checks.
export function dismissImageUpload(storageKey: string, key: string) {
  const saved = loadReceipts(storageKey);
  const item = saved.find(entry => entry.key === key);
  if (!item) return;
  // Even an old "rejected" receipt may have come from a proxy error without a definitive result.
  item.dismissed = true;
  localStorage.setItem(storageKey, JSON.stringify(saved));
}
export function forgetImageUploads(storageKey: string, keys: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(loadReceipts(storageKey).filter(item => !keys.includes(item.key))));
  } catch { /* New selections always get new keys, even if stale receipts cannot be removed. */ }
}

// Keep the original key, never the file contents or the server's error text.
export function markImageRetry(storageKey: string, key: string, retry: ImageUploadReceipt["retry"]) {
  try {
    const saved = loadReceipts(storageKey);
    const item = saved.find(entry => entry.key === key);
    if (item && item.retry !== retry) {
      item.retry = retry;
      localStorage.setItem(storageKey, JSON.stringify(saved));
    }
  } catch { /* The original receipt is still usable for manual verification. */ }
}

/** Read-only even for an expired upload. Recovery is an explicit action. */
export async function readRiskImageOperation(root: string, key: string, signal: AbortSignal) {
  const result = await riskImageRequest<RiskImageResult | null>(`${root}/operations/${encodeURIComponent(key)}`, { signal });
  if (result !== null && result?.image?.key !== key) throw Error("未收到匹配的图片核对结果");
  return result;
}

/** Only an explicit retry receives an existing key; a new selection never matches by name. */
export async function submitRiskImageUpload(root: string, item: ImageUploadReceipt & { file?: File }, signal: AbortSignal, canRecover = true) {
  const sizeError = item.file && riskImageSizeError(item.file);
  if (sizeError) throw Error(sizeError);
  const lookup = () => readRiskImageOperation(root, item.key, signal);
  let existing = await lookup();
  if (existing?.state === "uploading") {
    if (!canRecover) throw Error("图片仍在处理中，请稍后核对");
    existing = await riskImageRequest<RiskImageResult>(`${root}/operations/${encodeURIComponent(item.key)}/recover`, { method: "POST", signal });
    if (existing?.image?.key !== item.key) throw Error("未收到匹配的图片恢复结果");
    if (existing.state === "uploading") throw Error("服务端仍在处理图片，请稍后核对");
  }
  if (!item.file) {
    if (existing?.state === "active" || existing?.state === "deleted") return existing;
    if (existing === null) throw Error("暂未查到本次上传记录，可稍后核对或重新选择原文件重试");
    throw Error("本次上传未完成，请重新选择原文件重试");
  }
  const file = item.file;
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const matches = (result: RiskImageResult) => result?.state === "active" && result.image?.key === item.key &&
    result.sha256 === hash && result.image.size === file.size && result.image.mimeType === file.type;
  const body = new FormData(); body.set("key", item.key); body.set("file", file);
  try {
    // Even an active key must pass the server's content/actor check when a file is supplied.
    const uploaded = await riskImageRequest<RiskImageResult>(`${root}/uploads`, { method: "POST", body, signal });
    if (!matches(uploaded)) throw Error("未收到匹配的图片上传回执，请核对原操作");
    return uploaded;
  } catch (error) {
    // Never use a pre-existing active record to override a rejected explicit retry.
    if (signal.aborted || existing?.state === "active" || (error instanceof RiskImageHttpError && !error.uncertain)) throw error;
    // The gateway can return HTML 5xx after the application has already committed.
    const committed = await lookup().catch(() => undefined);
    if (committed && matches(committed)) return committed;
    throw error;
  }
}
