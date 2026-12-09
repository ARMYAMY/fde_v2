import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X, RotateCcw } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { RiskImageResult, ServerRiskImage } from "@contracts/projectRiskImages";

type Item = { key: string; name: string; file?: File; state: "uploading" | "success" | "failed"; error?: string };
type Snapshot = { images: ServerRiskImage[]; pending: RiskImageResult[] };
async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", ...init });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "图片操作失败，请重试");
  return result as T;
}
export function RiskImages({ projectId, riskId, editable, onChanged }: {
  projectId: number; riskId: number; editable: boolean; onChanged?: () => void;
}) {
  const { user } = useAuth();
  const confirm = useConfirm();
  const transport = useRef(new AbortController());
  useEffect(() => {
    if (transport.current.signal.aborted) transport.current = new AbortController();
    const controller = transport.current;
    return () => controller.abort();
  }, []);
  function request<T>(url: string, init?: RequestInit) {
    return fetchJson<T>(url, { ...init, signal: transport.current.signal });
  }
  const root = `/api/project-risk-images/${projectId}/${riskId}`;
  const receiptKey = `fde:risk-image-uploads:${user?.id}:${projectId}:${riskId}`;
  const query = useQuery({ queryKey: ["risk-images", user?.id, projectId, riskId],
    queryFn: () => request<Snapshot>(root), enabled: !!user, refetchOnWindowFocus: true });
  const [items, setItems] = useState<Item[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(receiptKey) || "[]");
      if (!Array.isArray(saved)) return [];
      return saved.filter(item => typeof item?.key === "string" && typeof item?.name === "string").slice(-20)
        .map(item => ({ key: item.key, name: item.name, state: "failed" as const, error: "请核对服务端结果，或重新选择同名文件重试" }));
    } catch { return []; }
  });
  const [message, setMessage] = useState("");
  const [view, setView] = useState<ServerRiskImage | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const imageUrl = (key: string) => `${root}/images/${encodeURIComponent(key)}`;
  const update = (key: string, change: Partial<Item>) => setItems(old => old.map(item => item.key === key ? { ...item, ...change } : item));
  async function upload(batch: Item[]) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage("");
    let succeeded = 0;
    for (const item of batch) {
      if (transport.current.signal.aborted) break;
      update(item.key, { state: "uploading", error: undefined });
      try {
        const existing = await request<RiskImageResult | null>(`${root}/operations/${item.key}`);
        if (existing?.state === "uploading") await request(`${root}/operations/${item.key}/recover`, { method: "POST" });
        if (existing?.state !== "active") {
          if (!item.file) throw Error("请重新选择同名文件重试，原上传编号会保留");
          const body = new FormData(); body.set("key", item.key); body.set("file", item.file);
          await request(`${root}/uploads`, { method: "POST", body });
        }
        update(item.key, { state: "success", file: undefined }); succeeded++;
      } catch (error) {
        // A transport failure does not prove the server failed. Reconcile before offering retry.
        let committed = false;
        try { committed = (await request<RiskImageResult | null>(`${root}/operations/${item.key}`))?.state === "active"; } catch { /* keep retry */ }
        if (committed) { update(item.key, { state: "success", file: undefined }); succeeded++; }
        else update(item.key, { state: "failed", error: error instanceof Error ? error.message : "上传失败" });
      }
    }
    await query.refetch();
    // Retain operation IDs across reloads; never store file content or credentials here.
    setMessage(succeeded === batch.length ? `已上传${succeeded}张图片` : `已上传${succeeded}张，${batch.length - succeeded}张未完成，可重试`);
    setBusy(false); lock.current = false;
    if (succeeded) onChanged?.();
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
      setMessage(result?.cleanupPending ? "已解除图片关联，文件清理未完成，可重试清理" : "图片已删除");
      if (view?.key === image.key) setView(null);
      setItems(old => old.filter(item => item.key !== image.key));
      try {
        const receipts = JSON.parse(localStorage.getItem(receiptKey) || "[]") as { key: string; name: string }[];
        localStorage.setItem(receiptKey, JSON.stringify(receipts.filter(item => item.key !== image.key)));
      } catch { /* authoritative tombstone still prevents an old operation from resurrecting the image */ }
      await query.refetch(); onChanged?.();
    } catch (error) { setMessage(error instanceof Error ? error.message : "删除失败，图片已保留"); }
    finally { setBusy(false); lock.current = false; }
  }
  async function recover(result: RiskImageResult) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      await request(`${root}/operations/${result.image.key}/${result.state === "uploading" ? "recover" : "cleanup"}`, { method: "POST" });
      await query.refetch(); setMessage("已核对服务端结果；未完成的上传可重新选择同名文件重试");
    } catch (error) { setMessage(error instanceof Error ? error.message : "核对失败，请重试"); }
    finally { lock.current = false; setBusy(false); }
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
      {editable && <label className="fr-add" title="上传图片到服务器"><Plus size={20} /><input type="file" multiple
        accept="image/png,image/jpeg,image/webp" disabled={busy} aria-label={`添加风险图片 ${riskId}`} onChange={event => {
          const files = Array.from(event.target.files ?? []); event.target.value = "";
          const used = new Set<string>();
          const batch = files.map(file => {
            const old = items.find(item => item.name === file.name && item.state === "failed" && !used.has(item.key));
            const pending = query.data?.pending.find(item => item.image.name === file.name && item.state !== "deleted" && !used.has(item.image.key));
            const key = old?.key ?? pending?.image.key ?? crypto.randomUUID(); used.add(key);
            return { key, name: file.name, file, state: "uploading" as const };
          });
          try {
            localStorage.setItem(receiptKey, JSON.stringify([...items.filter(item => !used.has(item.key) && item.state !== "success"), ...batch]
              .slice(-20).map(({ key, name }) => ({ key, name }))));
          } catch { setMessage("无法保存上传重试记录，请检查浏览器存储后重试"); return; }
          setItems(old => [...old.filter(item => !used.has(item.key)), ...batch]);
          if (batch.length) void upload(batch);
        }} /></label>}
    </div>
    {editable && <p className="text-[11px] text-zinc-500">静态PNG/JPEG/WebP · 每张10MB · 每条10张 · 项目风险图片200MB · 单边8192/总量1600万像素</p>}
    {query.isPending && <p className="text-xs text-zinc-500">正在读取图片…</p>}
    {query.isError && <button className="text-xs text-red-600" onClick={() => void query.refetch()}>图片读取失败，点击重试</button>}
    {items.filter(item => !query.data?.images.some(image => image.key === item.key) || item.state === "success").map(item => <div key={item.key} className="break-all text-xs" role="status">
      {item.name}：{item.state === "uploading" ? "上传中…" : item.state === "success" ? "上传成功" : item.error}
      {item.state === "failed" && item.file && <button disabled={busy} className="ml-2 text-red-600" onClick={() => void upload([item])}>重试上传</button>}
      {item.state === "failed" && !item.file && <button disabled={busy} className="ml-2 text-red-600" onClick={() => void upload([item])}>核对上传结果</button>}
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
