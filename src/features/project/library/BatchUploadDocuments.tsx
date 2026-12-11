import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { libraryExtensions, libraryStages } from "@contracts/libraryUpload";
import { libraryBatchLimit } from "@contracts/libraryBatchUpload";
import { selectBatchFile, submitBatchItem } from "./batchUpload";
import type { BatchItem } from "./batchUpload";

const labels = { waiting: "等待上传", uploading: "上传中", saved: "已保存", failed: "失败", unknown: "结果待确认" };
export function BatchUploadDocuments({ projectId, stage, latestVersion, onChanged, onClose }: {
  projectId: number; stage: string; latestVersion: () => Promise<number>;
  onChanged: () => Promise<unknown>; onClose: () => void;
}) {
  const [items, setItems] = useState<BatchItem[]>([]);
  const [category, setCategory] = useState(stage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const confirm = useConfirm();
  function add(files: File[]) {
    if (lock.current) return;
    if (items.length + files.length > libraryBatchLimit) { setError("每批最多20个文件，请分批选择"); return; }
    setItems(old => [...old, ...files.map(file => selectBatchFile(file, category))]); setError("");
  }
  async function run(batch: BatchItem[]) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      for (const item of batch) {
        setItems(old => old.map(row => row.id === item.id ? { ...row, state: "uploading" } : row));
        const result = await submitBatchItem(item, projectId, latestVersion);
        setItems(old => old.map(row => row.id === item.id ? result : row));
        if (result.state === "saved") {
          try {
            await onChanged();
            if (items.length === 1 && item.state === "waiting") onClose();
          } catch {
            setError("资料已保存，列表刷新失败，请重新读取");
          }
        }
      }
    } finally { lock.current = false; setBusy(false); }
  }
  async function close() {
    if (lock.current) return;
    if (items.some(row => row.state !== "saved") && !(await confirm({
      title: "关闭上传结果？", description: "已保存资料保留；未完成队列仅在当前窗口，关闭后将无法继续核对。", confirmLabel: "关闭",
    }))) return;
    onClose();
  }
  const count = (state: BatchItem["state"]) => items.filter(row => row.state === state).length;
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
        {items.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 border-b py-2 text-xs" aria-label={"上传项 " + item.file.name}>
          <span className="min-w-0 flex-1 break-all">{item.file.name} · {item.stage}</span>
          <span role="status">{labels[item.state]}{item.message ? "：" + item.message : ""}</span>
          {(item.state === "failed" || item.state === "unknown") && <Button size="sm" variant="outline" disabled={busy}
            onClick={() => void run([item])}>{item.state === "unknown" ? "核对结果" : "重试此项"}</Button>}
        </div>)}
        <p role="status">已保存 {count("saved")} · 失败 {count("failed")} · 待确认 {count("unknown")} · 等待 {count("waiting")} · 上传中 {count("uploading")}</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => void close()}>关闭上传窗口</Button>
        <Button disabled={busy || !count("waiting")} onClick={() => void run(items.filter(row => row.state === "waiting"))}>
          {busy ? "逐项上传中…" : "保存到资料库"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
