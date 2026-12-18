import { createBusinessId } from "@/lib/businessId";
import { libraryFileLimit } from "@contracts/libraryUpload";
import type { LibraryOperation } from "@contracts/libraryBatchUpload";

export type BatchItem = {
  id: string; name: string; file?: File; stage: string; occurredAt: string;
  digest?: string; pending?: boolean;
  state: "waiting" | "uploading" | "saved" | "failed" | "unknown";
  message?: string; sourceDocumentId?: number;
};
type Context = {
  actorId?: number;
  signal?: AbortSignal;
  remember?: (item: BatchItem) => void;
  retry?: boolean;
};

export function selectBatchFile(file: File, stage: string): BatchItem {
  return { id: createBusinessId(), name: file.name, file, stage, occurredAt: new Date().toISOString(), state: "waiting" };
}

// Keep the deadline active through body consumption, including stalled JSON.
async function requestJson(url: string, context: Context, timeout: number, body?: FormData) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.throwIfAborted();
  context.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET", body, signal: controller.signal, cache: "no-store",
      headers: context.actorId ? { "X-Upload-Actor": String(context.actorId) } : {},
    });
    return { response, body: await response.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener("abort", abort);
  }
}

function saved(item: BatchItem, id: number, duplicate?: boolean): BatchItem {
  return { ...item, state: "saved", sourceDocumentId: id,
    message: duplicate ? "相同内容已存在，保留原资料" : undefined };
}
const validId = (id: unknown): id is number => Number.isSafeInteger(id) && Number(id) > 0;
const uncertain = (item: BatchItem, reason: string): BatchItem =>
  ({ ...item, state: "unknown", message: reason + "，无法确认是否保存" });

async function lookup(item: BatchItem, projectId: number, context: Context, timeout: number) {
  const { response, body } = await requestJson(
    "/api/project-files/uploads/" + item.id + "?projectId=" + projectId, context, timeout
  );
  if ([401, 403, 404, 409, 412].includes(response.status))
    return uncertain(item, response.status === 409 ? "原资料或操作不可用" : "请检查登录状态和项目权限");
  if (!response.ok || !body || !Object.hasOwn(body, "operation")) throw Error("回执读取失败");
  const operation: LibraryOperation | null = body.operation;
  if (operation === null) return null;
  if (operation.operationId !== item.id) throw Error("上传回执不匹配");
  if (operation.state === "saved" && validId(operation.sourceDocumentId))
    return saved(item, operation.sourceDocumentId, operation.duplicate);
  if (operation.state === "failed") {
    const action = item.file ? "请重试此项" : item.digest ? "请重新选择原文件" : "请重新添加文件";
    return { ...item, state: "failed" as const, pending: false, message: "服务端保存失败，" + action };
  }
  if (operation.state === "pending") return "pending" as const;
  throw Error("上传回执无效");
}

async function reconcile(item: BatchItem, projectId: number, context: Context, started?: number): Promise<BatchItem> {
  const deadline = (started ?? Date.now()) + 20_000;
  let reason = "未收到保存回执";
  for (const delay of (started === undefined ? [0, 500, 1000, 2000] : [500, 1000, 2000])) {
    if (delay) await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        context.signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, Math.min(delay, deadline - Date.now())));
      context.signal?.addEventListener("abort", done, { once: true });
    });
    if (context.signal?.aborted) return uncertain(item, "已停止上传");
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const result = await lookup(item, projectId, context, Math.min(remaining, 4000));
      if (result === "pending") {
        item = { ...item, pending: true };
        context.remember?.(item);
      } else if (result) return result;
      reason = item.pending ? "服务端仍在处理" : "未收到保存回执";
    } catch {
      if (context.signal?.aborted) return uncertain(item, "已停止上传");
      reason = "网络或服务异常";
    }
  }
  return uncertain(item, reason);
}

export async function submitBatchItem(
  item: BatchItem, projectId: number, version: () => Promise<number | null>, context: Context = {},
): Promise<BatchItem> {
  if (item.state === "saved") return item;
  if (item.state === "unknown" && !context.retry) return reconcile(item, projectId, context);
  if (item.state === "failed" || item.state === "unknown") {
    // Only a deliberate retry can send bytes again. Never take over a pending writer.
    try {
      const started = Date.now();
      const result = await lookup(item, projectId, context, 4000);
      if (result === "pending" || (!result && item.pending)) {
        const pending = { ...item, pending: true };
        context.remember?.(pending);
        return reconcile(pending, projectId, context, started);
      }
      // A read-only retry can reveal failure, but must not silently become an upload.
      if (result && (result.state !== "failed" || item.pending || !item.file)) return result;
      if (result) item = result;
    } catch {
      return { ...item, message: "无法读取原操作，请检查网络后重试" };
    }
  }
  const file = item.file;
  if (!file) {
    if (item.digest) return { ...item, message: "请重新选择原文件后重试" };
    return uncertain(item, "未收到保存回执");
  }
  if (!file.size || file.size > libraryFileLimit)
    return { ...item, state: "failed", message: "文件须非空且不超过 50 MiB" };

  const form = new FormData();
  form.set("file", file); form.set("projectId", String(projectId));
  form.set("title", file.name); form.set("materialStage", item.stage);
  form.set("operationId", item.id); form.set("occurredAt", item.occurredAt);
  try {
    const currentVersion = await version();
    context.signal?.throwIfAborted();
    if (currentVersion === null) {
      const message = "当前账号无权上传项目资料";
      return item.state === "unknown" ? uncertain(item, message) : { ...item, state: "failed", message };
    }
    form.set("expectedProjectVersion", String(currentVersion));
  } catch {
    return { ...item, state: item.state === "unknown" ? "unknown" : "failed",
      message: context.signal?.aborted ? "已停止" : "无法读取项目版本，请检查网络与权限" };
  }
  context.remember?.(item);
  try {
    const { response, body } = await requestJson("/api/project-files/upload", context, 120_000, form);
    if (response.ok && body?.operationId === item.id && validId(body.item?.id))
      return saved(item, body.item.id, body.duplicate);
    if (response.status === 409) {
      // A concurrent POST can also return 409 while the original writer is still running.
      const checked = await reconcile(item, projectId, context);
      if (checked.state === "failed" && typeof body?.error === "string" && body.error && !body.error.includes("待确认"))
        return { ...checked, message: body.error };
      return checked;
    }
    if ([400,401,403,404,412,413,415,507].includes(response.status)) {
      const fallback = response.status === 413 ? "上传请求超过大小限制，单文件最大 50 MiB"
        : [401,403].includes(response.status) ? "请检查登录状态和项目权限" : "请检查文件、权限与容量";
      const message = typeof body?.error === "string" && body.error ? body.error : fallback;
      return item.state === "unknown" ? uncertain(item, message) : { ...item, state: "failed", message };
    }
  } catch {
    if (context.signal?.aborted) return uncertain(item, "已停止上传");
  }
  return reconcile(item, projectId, context);
}
