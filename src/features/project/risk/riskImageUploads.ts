import type { RiskImageResult } from "@contracts/projectRiskImages";
import { riskImageLimits } from "@contracts/projectRiskImages";

export type ImageUploadReceipt = { key: string; name: string };
export class RiskImageHttpError extends Error {}
export async function riskImageRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", ...init });
  let result;
  try { result = await response.json(); }
  catch (error) {
    if (!response.ok) throw new RiskImageHttpError(`图片请求失败（HTTP ${response.status}），请重试`);
    throw error;
  }
  if (!response.ok) throw new RiskImageHttpError(typeof result?.error === "string" ? result.error : "图片操作失败，请重试");
  return result as T;
}
export function readImageUploadReceipts(storageKey: string): ImageUploadReceipt[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(saved) ? saved.filter(item => typeof item?.key === "string" && typeof item?.name === "string").slice(-20) : [];
  } catch { return []; }
}
export function rememberImageUploads(storageKey: string, batch: ImageUploadReceipt[]) {
  const previous = readImageUploadReceipts(storageKey);
  const keys = new Set(batch.map(item => item.key));
  localStorage.setItem(storageKey, JSON.stringify([...previous.filter(item => !keys.has(item.key)),
    ...batch.map(({ key, name }) => ({ key, name }))].slice(-20)));
}
export function forgetImageUploads(storageKey: string, keys: string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(readImageUploadReceipts(storageKey).filter(item => !keys.includes(item.key))));
  } catch { /* New selections always get new keys, even if stale receipts cannot be removed. */ }
}

/** Only an explicit retry receives an existing key; a new selection never matches by name. */
export async function submitRiskImageUpload(root: string, item: ImageUploadReceipt & { file?: File }, signal: AbortSignal) {
  const operation = `${root}/operations/${encodeURIComponent(item.key)}`;
  let existing = await riskImageRequest<RiskImageResult | null>(operation, { signal });
  if (existing?.state === "uploading")
    existing = await riskImageRequest<RiskImageResult>(operation + "/recover", { method: "POST", signal });
  if (!item.file) {
    if (existing?.state === "active" || existing?.state === "deleted") return existing;
    throw Error("本次上传尚未完成，请通过此条记录重新选择原文件重试");
  }
  const file = item.file;
  if (!file.size || file.size > riskImageLimits.fileBytes) throw Error("单张图片须大于0且不超过10MB");
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const matches = (result: RiskImageResult | null) => result?.state === "active" && result.image.key === item.key &&
    result.sha256 === hash && result.image.size === file.size && result.image.mimeType === file.type;
  const body = new FormData(); body.set("key", item.key); body.set("file", file);
  try {
    // Even an active key must pass the server's content/actor check when a file is supplied.
    return await riskImageRequest<RiskImageResult>(`${root}/uploads`, { method: "POST", body, signal });
  } catch (error) {
    if (error instanceof RiskImageHttpError) throw error;
    // A lost response is successful only if this exact file's persisted digest agrees.
    const committed = await riskImageRequest<RiskImageResult | null>(operation, { signal });
    if (matches(committed)) return committed!;
    throw error;
  }
}
