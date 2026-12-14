import { useLayoutEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { purgeSubmit, type PurgeResult, type PurgeSubmit } from "@contracts/projectLibraryPurge";
import { createBusinessId } from "@/lib/businessId";
import { trpc, trpcClient } from "@/providers/trpc";
import type { BinRow } from "./LibraryRecycleBin";

type Unconfirmed = { request: PurgeSubmit; name: string };

// Keep only the confirmed operation identity in this account's tab. Replaying after a lost
// response always uses the original version and token; the server checks permissions again.
function readUnconfirmed(key: string, projectId: number): Unconfirmed | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    const request = purgeSubmit.safeParse(saved?.request);
    if (request.success && request.data.projectId === projectId && typeof saved?.name === "string") {
      return { request: request.data, name: saved.name };
    }
  } catch { /* Storage is optional in restricted browsers. */ }
  return null;
}

function isDefiniteRefusal(error: unknown) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  return !!code && ["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT", "PRECONDITION_FAILED"].includes(code);
}

const cleanupMessage = {
  none: "记录已永久移除",
  retained: "记录已移除，共享原文件已保留",
  pending: "记录已移除，原文件待清理",
  cleaned: "记录已移除，原文件已清理",
};

export function pendingCleanupMessage(result: Pick<PurgeResult, "lastAttemptFailed">) {
  return result.lastAttemptFailed ? "记录已移除，上次原文件清理失败，可重试" : cleanupMessage.pending;
}

export function useLibraryPurge(
  projectId: number, userId: number | undefined, enabled: boolean, refresh: () => Promise<void>,
) {
  const confirm = useConfirm();
  const notify = useNotify();
  const utils = trpc.useUtils();
  const key = `fde-library-purge:${projectId}:${userId}`;
  const [unconfirmed, setUnconfirmed] = useState(() => enabled ? readUnconfirmed(key, projectId) : null);
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { controller.current?.abort(); }, []);
  const pending = trpc.libraryRecycle.purgePending.useQuery({projectId}, {enabled, staleTime: 0});

  function remember(value: Unconfirmed) {
    setUnconfirmed(value);
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch { /* The in-memory operation remains available until this view closes. */ }
  }

  function forget(operation: Unconfirmed) {
    setUnconfirmed(null);
    try {
      if (readUnconfirmed(key, projectId)?.request.operationId === operation.request.operationId)
        sessionStorage.removeItem(key);
    } catch { /* The operation was already removed from memory. */ }
  }

  async function reread() {
    await Promise.all([refresh(), utils.libraryRecycle.purgePending.invalidate({projectId})]);
  }

  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (!enabled || guard.current) return;
    const current = new AbortController();
    controller.current = current;
    guard.current = true;
    setBusy(true);
    try { await work(current.signal); }
    catch (error) {
      if (!current.signal.aborted) notify.error("操作未完成", error instanceof Error ? error.message : "请刷新后核对");
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }

  async function showResult(result: PurgeResult, signal: AbortSignal) {
    if (signal.aborted) return;
    if (result.cleanup === "pending") {
      const message = pendingCleanupMessage(result);
      if (result.lastAttemptFailed) notify.error(message, result.name);
      else notify.info(message, result.name);
    }
    else notify.success(cleanupMessage[result.cleanup], result.name);
    await reread();
  }

  async function submit(operation: Unconfirmed, signal: AbortSignal) {
    let result: PurgeResult;
    try {
      result = await trpcClient.libraryRecycle.purge.mutate(operation.request);
    } catch (error) {
      if (!isDefiniteRefusal(error)) throw Error("尚未收到删除结果，请核对原操作结果。");
      forget(operation);
      if (!signal.aborted) await reread();
      throw error;
    }
    forget(operation);
    await showResult(result, signal);
  }

  function open(row: BinRow) {
    return run(async signal => {
      if (unconfirmed || row.version === undefined) return;
      const target = {projectId, kind: row.kind === "文件" ? "file" as const : "repository" as const,
        id:row.id, expectedVersion:row.version};
      const preview = await trpcClient.libraryRecycle.purgePreview.query(target);
      if (signal.aborted) return;
      if (preview.effect === "blocked") {
        notify.error("无法彻底删除", preview.reason);
        return;
      }
      const details = target.kind === "repository" ? "远端 Git 仓库和代码将保留。"
        : preview.effect === "keep-shared" ? "其他记录仍在使用原文件，共享原件将保留。"
        : preview.effect === "clean-original" ? "确认后将清理这份资料的原文件。" : "这条资料记录将永久移除。";
      const accepted = await confirm({
        title: "彻底删除这条记录？", description: `将永久移除《${preview.name}》，无法从回收站恢复。`,
        details, confirmLabel: "确认彻底删除", tone: "danger", signal,
      });
      if (!accepted || signal.aborted) return;
      const operation = {name:preview.name, request:{...target, operationId:createBusinessId(),
        confirmationToken:preview.confirmationToken}};
      remember(operation);
      await submit(operation, signal);
    });
  }

  return {busy, pending, unconfirmed, open,
    verify: () => run(async signal => { if (unconfirmed) await submit(unconfirmed, signal); }),
    retry: (record: PurgeResult) => run(async signal => {
      const {kind,id,operationId} = record;
      await showResult(await trpcClient.libraryRecycle.retryCleanup.mutate({projectId,kind,id,operationId}), signal);
    }),
  };
}
