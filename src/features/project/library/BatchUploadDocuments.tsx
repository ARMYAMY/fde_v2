import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { libraryExtensions, libraryStages } from "@contracts/libraryUpload";
import { libraryBatchLimit } from "@contracts/libraryBatchUpload";
import { selectBatchFile, submitBatchItem } from "./batchUpload";
import type { BatchItem } from "./batchUpload";
import { fileDigest } from "./libraryFileDigest";
import { readUploads, recoveryKey, trackUpload } from "./uploadRecovery";

const labels = { waiting: "", uploading: "上传中", saved: "已保存", failed: "失败", unknown: "失败" };

async function bounded<T>(work: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("读取超时")), 15_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function UploadBatch({ batch, title, showTitle, busy, onRetry }: {
  batch: BatchItem[]; title: string; showTitle: boolean; busy: boolean;
  onRetry: (row: BatchItem, file?: File) => void;
}) {
  const count = (state: BatchItem["state"]) => batch.filter(row => row.state === state).length;
  return <section aria-label={title}>
    {showTitle && <h3 className="text-sm font-medium">{title}</h3>}
    {batch.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 border-b py-2 text-xs" aria-label={"上传项 " + item.name}>
      <span className="min-w-0 flex-1 break-all">{item.name} · {item.stage}</span>
      {labels[item.state] && <span role="status">{labels[item.state]}{item.message ? "：" + item.message : ""}</span>}
      {(item.state === "failed" || item.state === "unknown") && <>
        {!item.file && !item.digest && item.state === "unknown" &&
          <span className="w-full break-all">旧记录缺少文件校验值，只能重试读取。如仍无法确认，请向管理员提供操作编号 {item.id}</span>}
        {(item.file || item.state === "unknown") && <Button size="sm" variant="outline" disabled={busy}
          onClick={() => onRetry(item)}>{item.file && !item.pending ? "重试此项" : "重试读取"}</Button>}
        {!item.file && item.digest && !item.pending && <label className="cursor-pointer underline">重新选择原文件
          <input type="file" className="sr-only" disabled={busy} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) onRetry(item, file);
          }} />
        </label>}
      </>}
    </div>)}
    <p className="mt-3" role="status">已保存 {count("saved")} · 失败 {count("failed") + count("unknown")} · 上传中 {count("uploading")}</p>
  </section>;
}

export function BatchUploadDocuments({ projectId, actorId, stage, latestVersion, onChanged, onClose }: {
  projectId: number; actorId: number; stage: string; latestVersion: () => Promise<number | null>;
  onChanged: () => Promise<unknown>; onClose: (saved?: string) => void;
}) {
  const key = recoveryKey(projectId, actorId);
  const [restored] = useState(() => new Map(readUploads(key).map(row => [row.id, row])));
  const [rows, setRows] = useState<BatchItem[]>(() =>
    Array.from(restored.values(), row => ({ ...row, state: "uploading" as const })));
  const items = rows.filter(row => !restored.has(row.id));
  const history = rows.filter(row => restored.has(row.id));
  const [category, setCategory] = useState(stage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef<AbortController | null>(null);
  const confirm = useConfirm();
  function add(files: File[]) {
    if (lock.current || busy) return;
    if (items.length + files.length > libraryBatchLimit) { setError("每批最多20个文件，请分批选择"); return; }
    if (files.some(file => rows.some(row =>
      row.name === file.name && (row.state === "unknown" || row.state === "uploading")))) {
      setError("同名文件有未完成的上传，请在原条目继续"); return;
    }
    setRows(old => [...old, ...files.map(file => selectBatchFile(file, category))]); setError("");
  }
  function replace(item: BatchItem) {
    setRows(old => old.map(row => row.id === item.id ? item : row));
  }
  function track(item: BatchItem, keep: boolean) {
    if (!trackUpload(key, item, keep)) setError("浏览器无法记录进度，请勿刷新页面");
  }
  async function submit(item: BatchItem, signal: AbortSignal, retry: boolean) {
    const result = await submitBatchItem(item, projectId, () => bounded(latestVersion), {
      actorId, signal, retry, remember: row => track(row, true),
    });
    if (signal.aborted && !retry && restored.has(item.id)) return;
    track(result, result.state === "unknown");
    replace(result);
    if (result.state === "saved") {
      try {
        await bounded(onChanged);
        if (!signal.aborted && rows.length === 1 && item.state === "waiting") onClose(result.message ?? "资料已保存");
      } catch {
        setError("资料已保存，列表刷新失败，请重新读取");
      }
    }
  }
  async function run(batch: BatchItem[], retry = false, replacement?: File) {
    if (lock.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    lock.current = controller; setBusy(true); setError("");
    setRows(old => old.map(row => batch.some(item => item.id === row.id)
      ? { ...row, state: "uploading", message: undefined } : row));
    try {
      for (const original of batch) {
        if (signal.aborted) { replace(original); continue; }
        let item = original;
        if (replacement) {
          try {
            if (!original.digest || replacement.name !== original.name ||
                await bounded(() => fileDigest(replacement)) !== original.digest) {
              replace(original); setError("文件与原操作不一致，无法重试"); continue;
            }
            item = { ...original, file: replacement };
          } catch { replace(original); setError("无法校验文件，请重新选择原件或换用新版浏览器"); continue; }
        } else if (original.file && !item.digest) {
          const file = original.file;
          try { item = { ...item, digest: await bounded(() => fileDigest(file)) }; }
          catch { replace({ ...original, state: "failed", message: "无法校验文件，请重新选择原件或换用新版浏览器" }); continue; }
        }
        if (signal.aborted) { replace(original); continue; }
        await submit(item, signal, retry);
      }
    } finally { lock.current = null; setBusy(false); }
  }
  const recoverItem = useEffectEvent((row: BatchItem, signal: AbortSignal) => submit(row, signal, false));
  useEffect(() => {
    // Read-only recovery has its own cancellation and never locks the new batch.
    const controller = new AbortController();
    const queue = restored.values();
    async function recover() {
      while (!controller.signal.aborted) {
        const row = queue.next();
        if (row.done) return;
        await recoverItem(row.value, controller.signal);
      }
    }
    const timer = setTimeout(() => {
      for (let i = 0; i < Math.min(3, restored.size); i++) void recover();
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); lock.current?.abort(); };
  }, [restored]);

  async function close() {
    if (lock.current) return;
    if (rows.some(row => row.file && row.state !== "saved") && !(await confirm({
      title: "关闭上传结果？", description: "已保存资料保留。关闭后需重新选择未上传文件，重新打开时会自动查询未返回结果的操作。", confirmLabel: "关闭",
    }))) return;
    onClose();
  }
  function retry(item: BatchItem, file?: File) {
    void run([item], true, file);
  }
  const waiting = items.filter(row => row.state === "waiting");
  return <Dialog open onOpenChange={open => { if (!open) void close(); }}>
    <DialogContent className="fl-dialog fl-upload-dialog" showCloseButton={!busy}>
      <DialogTitle>上传项目资料</DialogTitle>
      <div className="fl-dialog-body">
        <label className="fl-field">所属阶段<select value={category} disabled={busy}
          onChange={event => setCategory(event.target.value)}>
          {libraryStages.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <p className="text-xs text-zinc-500">每批最多20项，逐项上传；单文件最大50 MiB。阶段在选件时确定。</p>
        <label className="fl-upload" onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault(); add(Array.from(event.dataTransfer.files));
        }}><Upload size={24} /><strong>添加本次项目文件</strong>
          <input type="file" multiple aria-label="选择资料文件" disabled={busy}
            accept={libraryExtensions.map(ext => "." + ext).join(",")} onChange={event => {
              add(Array.from(event.target.files ?? [])); event.target.value = "";
            }} />
        </label>
        {error && <p role="alert">{error}</p>}
        {(items.length > 0 || !history.length) &&
          <UploadBatch batch={items} title="本次上传" showTitle={history.length > 0} busy={busy} onRetry={retry} />}
        {history.length > 0 &&
          <UploadBatch batch={history} title="此前上传" showTitle busy={busy} onRetry={retry} />}
      </div>
      <DialogFooter>
        {busy ? <Button variant="outline" onClick={() => lock.current?.abort()}>停止上传</Button>
          : <Button variant="outline" onClick={() => void close()}>关闭上传窗口</Button>}
        <Button disabled={busy || !waiting.length} onClick={() => void run(waiting)}>
          {busy ? "逐项上传中…" : "保存到资料库"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
