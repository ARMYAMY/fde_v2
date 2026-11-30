import { fusionStages } from "./stages";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../api/router";

export const materialStages = [...fusionStages, "其他"];
export type Source =
  inferRouterOutputs<AppRouter>["projectMemory"]["listSources"]["items"][number];
export type FileExtras = Record<
  string,
  { stage?: string; deletedAt?: string; purged?: boolean }
>;
export type LocalFile = {
  id: string;
  name: string;
  size: number;
  mime: string;
  previewContent?: string;
  createdAt: string;
  uploader: string;
};
export type RepositoryRecord = {
  id: string;
  name: string;
  url: string;
  branch: string;
  maintainer: string;
  description: string;
  createdAt: string;
  deletedAt?: string;
  purged?: boolean;
};
export type Material = {
  id: string;
  name: string;
  stage: string;
  createdAt: string;
  uploader: string;
  size: number | null;
  deletedAt?: string;
  source?: Source;
  local?: LocalFile;
};
export function safeURL(value: string) {
  try {
    const url = new URL(value.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    return url.href;
  } catch {
    return "";
  }
}
export function fileKind(name: string) {
  const ext = name.split(".").pop()?.toLowerCase();
  if (["doc", "docx"].includes(ext ?? "")) return ["word", "W", "Word 文档"];
  if (["ppt", "pptx"].includes(ext ?? "")) return ["ppt", "P", "PPT 演示文稿"];
  if (["xls", "xlsx", "csv"].includes(ext ?? ""))
    return ["sheet", "S", "Excel 表格"];
  if (ext === "pdf") return ["pdf", "", "PDF 文档"];
  if (["md", "markdown"].includes(ext ?? ""))
    return ["md", "MD", "Markdown 文档"];
  const mark = name.includes(".") && ext ? ext.toUpperCase() : "";
  return ["other", mark.slice(0, 3) || "F", mark ? mark + " 文件" : "资料文件"];
}

export function materialTime(stamp: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) return stamp;
  const date = new Date(stamp);
  if (Number.isNaN(date.valueOf())) return "—";
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join(
      "-"
    ) +
    " " +
    [two(date.getHours()), two(date.getMinutes())].join(":")
  );
}
export function prettySize(bytes: number | null) {
  if (bytes === null) return "—";
  if (bytes < 1024) return bytes + " B";
  const kilobytes = bytes < 1024 * 1024;
  const size = bytes / (kilobytes ? 1024 : 1024 * 1024);
  return Number(size.toFixed(size < 10 ? 1 : 0)) + (kilobytes ? " KB" : " MB");
}

// Binary formats without an upload endpoint remain in this browser, independent of string storage quotas.
async function materialStore<T>(
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("fde-project-library-files", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("files", mode);
      const req = action(tx.objectStore("files"));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? req.error);
      tx.onerror = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}
export function readLibraryBlob(
  userId: number,
  projectId: number,
  fileId: string
): Promise<Blob | undefined> {
  return materialStore("readonly", s => s.get([userId, projectId, fileId]));
}
export function storeLibraryBlob(
  userId: number,
  projectId: number,
  fileId: string,
  file: File
) {
  return materialStore("readwrite", s =>
    s.put(file, [userId, projectId, fileId])
  );
}
export function deleteLibraryBlob(
  userId: number,
  projectId: number,
  fileId: string
) {
  return materialStore("readwrite", s => s.delete([userId, projectId, fileId]));
}
