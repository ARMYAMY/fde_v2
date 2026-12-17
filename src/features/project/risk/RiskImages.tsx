import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X, RotateCcw } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { riskImageLimits } from "@contracts/projectRiskImages";
import type { RiskImageResult, ServerRiskImage } from "@contracts/projectRiskImages";

import { riskImageRequest, readImageUploadReceipts, rememberImageUploads, forgetImageUploads,
  RiskImageHttpError, markImageRetry, riskImageSizeError, submitRiskImageUpload } from "./riskImageUploads";
import { isBrowserProject } from "@/components/project/fusion/demo/enabled";

type Item = { key: string; name: string; file?: File; state: "uploading" | "success" | "failed" | "unconfirmed" | "deleted"; error?: string };
type Snapshot = { images: ServerRiskImage[]; pending: RiskImageResult[] };
type Props = { projectId: number; riskId: number; editable: boolean; onChanged?: () => void };
export function RiskImages(props: Props) {
  if (isBrowserProject(props.projectId)) return <p className="text-xs text-zinc-500">样例项目仅展示本地图片；请在正式项目上传服务端图片。</p>;
  return <ServerRiskImages {...props} />;
}
function ServerRiskImages({ projectId, riskId, editable, onChanged }: Props) {
  const { user } = useAuth();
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
  const receiptKey = `fde:risk-image-uploads:${user?.id}:${projectId}:${riskId}`;
  const query = useQuery({ queryKey: ["risk-images", user?.id, projectId, riskId],
    queryFn: async () => {
      const snapshot = await request<Snapshot>(root);
      forgetImageUploads(receiptKey, [...snapshot.images.map(image => image.key),
        ...snapshot.pending.filter(item => item.state === "deleted").map(item => item.image.key)]);
      return snapshot;
    }, enabled: !!user, refetchOnWindowFocus: true });
  const [items, setItems] = useState<Item[]>(() => readImageUploadReceipts(receiptKey)
    .map(item => ({ key: item.key, name: item.name, state: item.retry === "rejected" ? "failed" : "unconfirmed",
      error: item.retry === "rejected" ? "上次上传被拒绝，请检查后重选原文件" :
        item.retry === "uncertain" ? "上次上传未确认成功，可核对或重选原文件" : "上次上传结果待核对" })));
  const [message, setMessage] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [view, setView] = useState<ServerRiskImage | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const imageUrl = (key: string) => `${root}/images/${encodeURIComponent(key)}`;
  const update = (key: string, change: Partial<Item>) => setItems(old => old.map(item => item.key === key ? { ...item, ...change } : item));
  async function upload(batch: Item[]) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage("");
    let succeeded = 0;
    let resolved = 0;
    for (const item of batch) {
      if (transport.current.signal.aborted) break;
      update(item.key, { state: "uploading", error: undefined });
      if (item.file) markImageRetry(receiptKey, item.key, undefined);
      try {
        const result = await submitRiskImageUpload(root, item, transport.current.signal);
        forgetImageUploads(receiptKey, [item.key]);
        resolved++;
        update(item.key, { state: result.state === "deleted" ? "deleted" : "success", file: undefined });
        if (result.state === "active") succeeded++;
      } catch (error) {
        if (item.file && !transport.current.signal.aborted) {
          markImageRetry(receiptKey, item.key, error instanceof RiskImageHttpError && error.rejectedUpload ? "rejected" : "uncertain");
        }
        update(item.key, { state: "failed", error: error instanceof Error ? error.message : "上传失败" });
      }
    }
    await query.refetch();
    // Only unresolved operation IDs survive reloads; new selections are always independent.
    if (batch.every(item => !item.file)) {
      if (resolved === batch.length) notify.success("已核对上传结果");
      else setMessage("上传结果尚未确认，请按原记录提示处理");
    } else if (succeeded === batch.length) {
      notify.success(`已上传${succeeded}张图片`);
    } else {
      setMessage(`已上传${succeeded}张，${batch.length - succeeded}张未完成，可重试`);
    }
    setBusy(false); lock.current = false;
    // Failed reservations/compensation can also advance the parent version.
    onChanged?.();
  }
  async function remove(image: ServerRiskImage) {
    if (lock.current || !(await confirm({ title: "删除这张风险图片？", description: image.name,
      confirmLabel: "删除图片", tone: "danger" }))) return;
    lock.current = true; setBusy(true);
    try {
      let result: RiskImageResult | null;
      try { result = await request<RiskImageResult>(imageUrl(image.key), { method: "DELETE" }); }
      catch (error) {
        result = await request<RiskImageResult | null>(`${root}/operations/${image.key}`);
        if (result?.state !== "deleted") throw error;
      }
      if (result?.cleanupPending) setMessage("已解除图片关联，文件清理未完成，可重试清理");
      else { setMessage(""); notify.success("图片已删除"); }
      if (view?.key === image.key) setView(null);
      setItems(old => old.filter(item => item.key !== image.key));
      forgetImageUploads(receiptKey, [image.key]);
      await query.refetch(); onChanged?.();
    } catch (error) { setMessage(error instanceof Error ? error.message : "删除失败，图片已保留"); }
    finally { setBusy(false); lock.current = false; }
  }
  async function recover(result: RiskImageResult) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      const latest = await request<RiskImageResult>(`${root}/operations/${result.image.key}/${result.state === "uploading" ? "recover" : "cleanup"}`, { method: "POST" });
      if (latest.state === "active" || latest.state === "deleted") forgetImageUploads(receiptKey, [result.image.key]);
      await query.refetch(); setMessage("已核对服务端结果；未完成的上传请通过原记录重试");
    } catch (error) { setMessage(error instanceof Error ? error.message : "核对失败，请重试"); }
    finally { lock.current = false; setBusy(false); onChanged?.(); }
  }
  return <div className="min-w-0 space-y-2" aria-label="服务端风险图片">
    <div className="flex flex-wrap gap-2">
      {query.data?.images.map(image => <div key={image.key} className="relative h-16 w-20 shrink-0 rounded border border-zinc-200">
        <button type="button" className="h-full w-full" aria-label={`放大 ${image.name}`} onClick={() => setView(image)}>
          <img src={imageUrl(image.key)} alt={image.name} className="h-full w-full rounded object-cover" />
        </button>
        {editable && <button type="button" disabled={busy} className="absolute -right-1 -top-1 rounded bg-white p-0.5 text-red-600 shadow"
          aria-label={`删除图片 ${image.name}`} onClick={() => void remove(image)}><X size={14} /></button>}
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
    {items.filter(item => !query.data?.images.some(image => image.key === item.key) || (item.state === "failed" && item.file)).map(item => <div key={item.key} className="break-all text-xs" role="status">
      {item.name}：{item.state === "uploading" ? "上传中…" : item.state === "success" ? "上传成功" : item.state === "deleted" ? "原上传图片已删除" : item.error}
      {item.state === "failed" && item.file && <button disabled={busy} className="ml-2 text-red-600" onClick={() => void upload([item])}>重试上传</button>}
      {(item.state === "failed" || item.state === "unconfirmed") && !item.file && <button disabled={busy} className="ml-2 text-red-600" onClick={() => void upload([item])}>核对上传结果</button>}
      {editable && (item.state === "failed" || item.state === "unconfirmed") && !item.file && <label className="ml-2 text-red-600">
        选择原文件重试<input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
          aria-label={`重新选择原文件重试 ${item.name}`} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (!file) return;
            const error = riskImageSizeError(file);
            setSelectionError(error ? `${file.name}：${error}` : "");
            if (error) return;
            update(item.key, { file }); void upload([{ ...item, file }]);
          }} />
      </label>}
    </div>)}
    {editable && query.data?.pending.map(item => <div key={item.image.key} className="break-all text-xs text-zinc-500">
      {item.image.name}：{item.cleanupPending ? "待清理" : "上传未完成"}
      <button disabled={busy} className="ml-2 inline-flex items-center gap-1 text-red-600" onClick={() => void recover(item)}>
        <RotateCcw size={12} />{item.cleanupPending ? "重试清理" : "核对结果"}</button>
      {item.state === "failed" && <button disabled={busy} className="ml-2 text-red-600" onClick={() => void remove(item.image)}>放弃本次上传</button>}
    </div>)}
    {message && <p role="status" className="break-words text-xs text-zinc-600">{message}</p>}
    <Dialog open={!!view} onOpenChange={open => { if (!open) setView(null); }}>
      <DialogContent className="max-w-3xl"><DialogTitle className="break-all">{view?.name}</DialogTitle>
        {view && <img src={imageUrl(view.key)} alt={view.name} className="max-h-[70vh] w-full object-contain" />}
      </DialogContent>
    </Dialog>
  </div>;
}
