import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X, RotateCcw } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { riskImageLimits } from "@contracts/projectRiskImages";
import type { RiskImageResult, ServerRiskImage } from "@contracts/projectRiskImages";

import { riskImageRequest, readImageUploadReceipts, rememberImageUploads, forgetImageUploads,
  dismissImageUpload, readRiskImageOperation,
  RiskImageHttpError, markImageRetry, riskImageSizeError, submitRiskImageUpload } from "./riskImageUploads";
import { isBrowserProject } from "@/components/project/fusion/demo/enabled";

type Item = { key: string; name: string; file?: File; dismissed?: boolean; state: "uploading" | "failed" | "unconfirmed"; error?: string };
type Snapshot = { images: ServerRiskImage[]; pending: RiskImageResult[] };
type Props = { projectId: number; riskId: number; editable: boolean; onChanged?: () => void };
export function RiskImages(props: Props) {
  if (isBrowserProject(props.projectId)) return <p className="text-xs text-zinc-500">样例项目仅展示本地图片；请在正式项目上传服务端图片。</p>;
  return <ServerRiskImages {...props} />;
}
function ServerRiskImages(props: Props) {
  const { user } = useAuth();
  if (!user) return null;
  const scope = `${user.id}:${props.projectId}:${props.riskId}`;
  return <RiskImageCard key={scope} {...props} userId={user.id} receiptKey={`fde:risk-image-uploads:${scope}`} />;
}
function RiskImageCard({ projectId, riskId, editable, onChanged, userId, receiptKey }: Props & { userId: number; receiptKey: string }) {
  const confirm = useConfirm();
  const notify = useNotify();
  const transport = useRef(new AbortController());
  useEffect(() => {
    if (transport.current.signal.aborted) transport.current = new AbortController();
    const controller = transport.current;
    return () => controller.abort();
  }, []);
  function request<T>(url: string, init?: RequestInit) {
    return riskImageRequest<T>(url, { ...init, signal: transport.current.signal });
  }
  const root = `/api/project-risk-images/${projectId}/${riskId}`;
  const [history] = useState(() => readImageUploadReceipts(receiptKey));
  const [items, setItems] = useState<Item[]>(() => history
    .map(item => ({ key: item.key, name: item.name, dismissed: item.dismissed, state: item.retry === "rejected" ? "failed" : "unconfirmed",
      error: item.retry === "rejected" ? "上次上传失败" : "上传结果待核对" })));
  const [expanded, setExpanded] = useState(false);
  const checking = useRef(new Set(history.map(item => item.key)));
  const settleHistory = useCallback((keys: string[]) => {
    const settled = keys.filter(key => checking.current.delete(key));
    if (!settled.length) return false;
    forgetImageUploads(receiptKey, settled);
    setItems(old => old.filter(item => !settled.includes(item.key)));
    return true;
  }, [receiptKey]);
  const queryClient = useQueryClient();
  const queryKey = ["risk-images", userId, projectId, riskId] as const;
  const query = useQuery({ queryKey,
    queryFn: async ({ signal }) => {
      const snapshot = await riskImageRequest<Snapshot>(root, { signal });
      if (!signal.aborted) settleHistory([...snapshot.images.map(image => image.key),
        ...snapshot.pending.filter(item => item.state === "deleted").map(item => item.image.key)]);
      return snapshot;
    }, staleTime: 0, refetchOnWindowFocus: true });
  const { refetch, isFetchedAfterMount } = query;
  // Only reconcile records restored on entry. Never replay a POST or replace a newer explicit retry.
  useEffect(() => {
    if (!isFetchedAfterMount) return;
    const { signal } = transport.current;
    async function reconcile() {
      let changed = false;
      for (const { key } of history) {
        if (signal.aborted) return;
        if (!checking.current.has(key)) continue;
        const result = await readRiskImageOperation(root, key, signal).catch(() => null);
        if (signal.aborted) return;
        if (result?.state === "active" || result?.state === "deleted") {
          if (settleHistory([key])) changed = true;
        }
      }
      if (changed) void refetch();
    }
    void reconcile();
  }, [history, root, refetch, settleHistory, isFetchedAfterMount]);
  const [message, setMessage] = useState("");
  const [summary, setSummary] = useState<{ succeeded: number; keys: Set<string> } | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const [view, setView] = useState<ServerRiskImage | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const imageUrl = (key: string) => `${root}/images/${encodeURIComponent(key)}`;
  const update = (key: string, change: Partial<Item>) => setItems(old => old.map(item => item.key === key ? { ...item, ...change } : item));
  function dismiss(key: string) {
    // Only completed notices have a close button. Unrelated network work must not block local dismissal.
    try { dismissImageUpload(receiptKey, key); }
    catch { setMessage("无法关闭提示，请检查浏览器存储后重试"); return; }
    update(key, { dismissed: true, file: undefined });
    setMessage("");
  }
  async function discardStaleFailures(keys: ReadonlySet<string>) {
    // A list started before the retry must not restore an outdated abandon action.
    await queryClient.cancelQueries({ queryKey, exact: true });
    if (transport.current.signal.aborted) return;
    queryClient.setQueryData<Snapshot>(queryKey, current => {
      if (!current) return;
      const pending = current.pending.filter(item => item.state !== "failed" || !keys.has(item.image.key));
      return pending.length === current.pending.length ? undefined : { ...current, pending };
    });
  }
  async function upload(batch: Item[]) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage(""); setSummary(null);
    let succeeded = 0;
    let resolved = 0;
    const attempted = new Set(batch.map(item => item.key));
    for (const item of batch) {
      if (transport.current.signal.aborted) break;
      if (item.file) checking.current.delete(item.key);
      update(item.key, { state: "uploading", error: undefined });
      if (item.file) markImageRetry(receiptKey, item.key, undefined);
      try {
        const result = await submitRiskImageUpload(root, item, transport.current.signal, editable);
        if (transport.current.signal.aborted) return;
        checking.current.delete(item.key);
        forgetImageUploads(receiptKey, [item.key]);
        resolved++;
        setItems(old => old.filter(entry => entry.key !== item.key));
        if (result.state === "active") succeeded++;
      } catch (error) {
        const rejected = error instanceof RiskImageHttpError && error.rejectedUpload;
        if (item.file && !transport.current.signal.aborted) {
          markImageRetry(receiptKey, item.key, rejected ? "rejected" : "uncertain");
        }
        const detail = error instanceof Error ? error.message : "上传失败";
        update(item.key, rejected ? { state: "failed", error: detail }
          : { state: "unconfirmed", error: `上传结果尚未确认，${detail}` });
      }
    }
    if (transport.current.signal.aborted) return;
    // Even a lost response followed by a failed lookup may hide a committed upload.
    // Keep its local receipt, but only a new list can authorize another abandon action.
    await discardStaleFailures(attempted);
    if (transport.current.signal.aborted) return;
    // React Query may pause a refresh indefinitely while offline. The batch has already settled.
    void refetch();
    // Only unresolved operation IDs survive reloads; new selections are always independent.
    if (batch.every(item => !item.file)) {
      if (resolved === batch.length) notify.success("已核对上传结果");
    } else if (succeeded === batch.length) {
      notify.success(`已上传${succeeded}张图片`);
    } else if (batch.length > 1) {
      setSummary({ succeeded, keys: attempted });
    }
    setBusy(false); lock.current = false;
    // Failed reservations/compensation can also advance the parent version.
    onChanged?.();
  }
  async function remove(image: ServerRiskImage, action: "abandon" | "delete") {
    const abandon = action === "abandon";
    if (lock.current || !(await confirm({ title: abandon ? "放弃本次上传？" : "删除这张风险图片？",
      description: image.name, confirmLabel: abandon ? "确认放弃" : "删除图片", tone: "danger", signal: transport.current.signal }))) return;
    if (lock.current || transport.current.signal.aborted) return;
    if (abandon && !queryClient.getQueryData<Snapshot>(queryKey)?.pending.some(
      item => item.state === "failed" && item.image.key === image.key)) return;
    lock.current = true; setBusy(true);
    try {
      let result: RiskImageResult | null;
      try {
        result = abandon
          ? await request<RiskImageResult>(`${root}/operations/${encodeURIComponent(image.key)}/abandon`, { method: "POST" })
          : await request<RiskImageResult>(imageUrl(image.key), { method: "DELETE" });
        if (result?.state !== "deleted" || result.image?.key !== image.key) throw Error("图片操作结果尚未确认");
      } catch (error) {
        result = await readRiskImageOperation(root, image.key, transport.current.signal).catch(() => null);
        if (result?.state !== "deleted") throw error;
      }
      if (result.cleanupPending) setMessage("已解除图片关联，文件清理未完成，可重试清理");
      else { setMessage(""); notify.success(abandon ? "已放弃本次上传" : "图片已删除"); }
      if (view?.key === image.key) setView(null);
      setItems(old => old.filter(item => item.key !== image.key));
      forgetImageUploads(receiptKey, [image.key]);
      if (!abandon) await refetch();
      onChanged?.();
    } catch (error) { setMessage(error instanceof Error ? error.message : "图片操作失败，请核对结果"); }
    finally {
      if (abandon && !transport.current.signal.aborted) {
        await discardStaleFailures(new Set([image.key]));
        if (!transport.current.signal.aborted) void refetch();
      }
      setBusy(false); lock.current = false;
    }
  }
  async function recover(result: RiskImageResult) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      const latest = await request<RiskImageResult>(`${root}/operations/${result.image.key}/${result.state === "uploading" ? "recover" : "cleanup"}`, { method: "POST" });
      if (latest.state === "active" || latest.state === "deleted") {
        forgetImageUploads(receiptKey, [result.image.key]);
        setItems(old => old.filter(item => item.key !== result.image.key));
      }
      await query.refetch();
      setMessage(latest.state === "failed" ? "上传未完成，请原上传者选择原文件重试" : "已核对服务端结果");
    } catch (error) { setMessage(error instanceof Error ? error.message : "核对失败，请重试"); }
    finally { lock.current = false; setBusy(false); onChanged?.(); }
  }
  function retryPicker(item: Item) {
    return <label className="ml-2 text-red-600">
      选择原文件重试<input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        aria-label={`重新选择原文件重试 ${item.name}`} onChange={event => {
          const file = event.target.files?.[0]; event.target.value = "";
          if (!file || lock.current) return;
          const error = riskImageSizeError(file);
          setSelectionError(error ? `${file.name}：${error}` : "");
          if (error) return;
          if (item.dismissed) {
            try { rememberImageUploads(receiptKey, [item]); }
            catch { setMessage("无法保存上传重试记录，请检查浏览器存储后重试"); return; }
            setExpanded(true);
          }
          update(item.key, { file, dismissed: false });
          void upload([{ ...item, file }]);
        }} />
    </label>;
  }
  const notices = items.filter(item => !item.dismissed && item.state !== "uploading");
  const retryCount = editable && summary ? notices.filter(item => item.file && summary.keys.has(item.key)).length : 0;
  const uploading = items.filter(item => item.state === "uploading").length;
  return <div className="min-w-0 space-y-2" aria-label="服务端风险图片">
    <div className="flex flex-wrap gap-2">
      {query.data?.images.map(image => <div key={image.key} className="relative h-16 w-20 shrink-0 rounded border border-zinc-200">
        <button type="button" className="h-full w-full" aria-label={`放大 ${image.name}`} onClick={() => setView(image)}>
          <img src={imageUrl(image.key)} alt={image.name} className="h-full w-full rounded object-cover" />
        </button>
        {editable && <button type="button" disabled={busy} className="absolute -right-1 -top-1 rounded bg-white p-0.5 text-red-600 shadow"
          aria-label={`删除图片 ${image.name}`} onClick={() => void remove(image, "delete")}><X size={14} /></button>}
      </div>)}
      {editable && <Tooltip><label className="fr-add"><Plus size={20} /><TooltipTrigger asChild><input type="file" multiple
        accept="image/png,image/jpeg,image/webp" disabled={busy} aria-label={`添加风险图片 ${riskId}`} onChange={event => {
          const files = Array.from(event.target.files ?? []); event.target.value = "";
          if (!files.length) return;
          const batch: Item[] = [];
          const errors: string[] = [];
          for (const file of files) {
            const error = riskImageSizeError(file);
            if (error) errors.push(`${file.name}：${error}`);
            else batch.push({ key: crypto.randomUUID(), name: file.name, file, state: "uploading" });
          }
          setSelectionError(errors.join("；"));
          if (!batch.length) { setMessage(""); return; }
          try { rememberImageUploads(receiptKey, batch); }
          catch { setMessage("无法保存上传重试记录，请检查浏览器存储后重试"); return; }
          setExpanded(false);
          setItems(old => [...old, ...batch]);
          void upload(batch);
        }} /></TooltipTrigger></label>
        <TooltipContent sideOffset={6} collisionPadding={12} className="max-w-64 leading-5">
          静态 PNG、JPEG 或 WebP，每张不超过 {riskImageLimits.fileBytes / 1024 ** 2} MB，
          每条风险最多 {riskImageLimits.perRisk} 张，项目风险图片合计最多 {riskImageLimits.projectBytes / 1024 ** 2} MB。
          单边不超过 {riskImageLimits.dimension} 像素，总计不超过 {riskImageLimits.pixels / 10000} 万像素。
        </TooltipContent>
      </Tooltip>}
    </div>
    {selectionError && <p role="alert" className="break-all text-xs text-red-600">{selectionError}</p>}
    {query.isPending && <p className="text-xs text-zinc-500">正在读取图片…</p>}
    {query.isError && <button className="text-xs text-red-600" onClick={() => void query.refetch()}>图片读取失败，点击重试</button>}
    {uploading > 0 && <p role="status" className="text-xs text-zinc-500">正在处理 {uploading} 张图片…</p>}
    {(expanded ? notices : notices.slice(-1)).map(item => <div key={item.key} className="break-all text-xs" role="status">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1">{item.name}：{item.error}</span>
        <button type="button" aria-label={`关闭上传提示 ${item.name}`}
          className="shrink-0 text-zinc-500 hover:text-red-600" onClick={() => dismiss(item.key)}>关闭</button>
      </div>
      {editable && item.file && <button type="button" disabled={busy} className="text-red-600" onClick={() => void upload([item])}>重试上传</button>}
      {!item.file && <button type="button" disabled={busy} className="text-red-600" onClick={() => void upload([item])}>核对上传结果</button>}
      {editable && !item.file && retryPicker(item)}
    </div>)}
    {notices.length > 1 && <button type="button" className="text-xs text-zinc-500 hover:text-red-600"
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? "收起上传提示" : `查看其他 ${notices.length - 1} 条上传提示`}
    </button>}
    {editable && query.data?.pending.map(item => {
      const hidden = item.state === "failed" && items.find(entry => entry.dismissed && entry.key === item.image.key);
      return <div key={item.image.key} className="break-all text-xs text-zinc-500">
        {item.image.name}：{item.cleanupPending ? "待清理" : "上传未完成"}
        <button disabled={busy} className="ml-2 inline-flex items-center gap-1 text-red-600" onClick={() => void recover(item)}>
          <RotateCcw size={12} />{item.cleanupPending ? "重试清理" : "核对结果"}</button>
        {hidden && retryPicker(hidden)}
        {item.state === "failed" && isFetchedAfterMount && query.isSuccess &&
          <button type="button" disabled={busy} className="ml-2 text-red-600" onClick={() => void remove(item.image, "abandon")}>放弃本次上传</button>}
      </div>;
    })}
    {summary && retryCount > 0 && <p role="status" className="break-words text-xs text-zinc-600">
      已上传{summary.succeeded}张，{retryCount}张未完成，可重试
    </p>}
    {message && <p role="status" className="break-words text-xs text-zinc-600">{message}</p>}
    <Dialog open={!!view} onOpenChange={open => { if (!open) setView(null); }}>
      <DialogContent className="max-w-3xl"><DialogTitle className="break-all">{view?.name}</DialogTitle>
        {view && <img src={imageUrl(view.key)} alt={view.name} className="max-h-[70vh] w-full object-contain" />}
      </DialogContent>
    </Dialog>
  </div>;
}
