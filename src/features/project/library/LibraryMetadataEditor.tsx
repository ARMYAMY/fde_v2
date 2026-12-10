import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { FileIcon } from "@/components/project/fusion/LibraryDocuments";
import { libraryStages } from "../../../../contracts/libraryUpload";
import { libraryDisplayName, libraryStage, normalizeLibraryName } from "../../../../domain/project/libraryMetadata";

export type LibraryMetadataDraft = {
  mode: "name" | "stage";
  value: string;
  localId?: string;
  name: string;
  source?: { id: number; version: number; title: string; originalFileName: string | null; materialStage: string | null };
};

/** Keep the opening version and input independent of background list refreshes. */
export function LibraryMetadataEditor({ projectId, draft, canEdit, onLocalSave, onChanged, onClose }: {
  projectId: number;
  canEdit: boolean;
  draft: LibraryMetadataDraft;
  onLocalSave?: (value: string) => void;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(draft.value);
  const [version, setVersion] = useState(draft.source?.version ?? 0);
  const [error, setError] = useState("");
  const [reviewRequired, setReviewRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const utils = trpc.useUtils();
  const mutation = trpc.projectMemory.updateSourceMetadata.useMutation();
  const notify = useNotify();
  const name = draft.name;
  const readCurrent = async () => {
    const result = await utils.projectMemory.listSources.fetch({ projectId, includeArchived: false }, { staleTime: 0 });
    const current = result.items.find(row => row.id === draft.source?.id);
    if (!current) throw Error("资料不存在或已归档，输入已保留");
    return current;
  };
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "操作失败，输入已保留"); }
    finally { lock.current = false; setBusy(false); }
  }
  async function finish(message: string) {
    try { await onChanged(); }
    catch { notify.error("资料已保存", "列表暂时刷新失败，请稍后刷新核对"); }
    notify.success(message);
    onClose();
  }
  async function review() {
    const current = await readCurrent();
    setVersion(current.version);
    setReviewRequired(false);
    setError(`最新资料：${libraryDisplayName(current.title, current.originalFileName)} · ${libraryStage(current.materialStage)}。请核对保留的输入后再保存。`);
  }
  async function save() {
    if (reviewRequired || !canEdit) return;
    const normalized = draft.mode === "name" ? normalizeLibraryName(value, draft.source ? draft.source.originalFileName : draft.name) : value;
    setError("");
    if (!draft.source) {
      if (!onLocalSave) throw Error("此资料仅保存在本机，不能保存为共享资料");
      onLocalSave(normalized);
      onClose();
      return;
    }
    try {
      const project = await utils.project.get.fetch({ projectId }, { staleTime: 0 });
      await mutation.mutateAsync({ sourceDocumentId: draft.source.id, expectedVersion: version,
        expectedProjectVersion: project.project.version,
        ...(draft.mode === "name" ? { title: normalized } : { materialStage: normalized }) });
    } catch (failure) {
      setReviewRequired(true);
      setError(failure instanceof Error ? failure.message : "结果未确认，输入已保留");
      try {
        const current = await readCurrent();
        if (draft.mode === "name" ? current.title === normalized : libraryStage(current.materialStage) === normalized)
          await finish("已回读核对，服务端内容与本次输入一致");
      } catch { setError("暂时无法核对服务端结果，输入已保留，请先重新读取"); }
      return;
    }
    await finish("已保存");
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="fl-dialog fl-edit-dialog" showCloseButton={!busy}>
      <DialogTitle>{draft.mode === "name" ? "重命名资料" : "调整所属阶段"}</DialogTitle>
      <div className="fl-edit-heading"><FileIcon name={name} /><span>{name}</span></div>
      <label className="fl-field">
        {draft.mode === "name" ? "文件名称" : "所属阶段"}
        {draft.mode === "name" ? <input maxLength={200} autoFocus value={value} disabled={busy}
          onFocus={event => { const dot = value.lastIndexOf("."); event.currentTarget.setSelectionRange(0, dot > 0 ? dot : value.length); }}
          onChange={event => setValue(event.target.value)} /> :
          <select value={value} disabled={busy} onChange={event => setValue(event.target.value)}>
            {libraryStages.map(stage => <option key={stage}>{stage}</option>)}
          </select>}
      </label>
      {error && <p role="alert">{error}</p>}
      {!canEdit && <p role="alert">当前无权保存，输入已保留。</p>}
      <DialogFooter>
        {reviewRequired && <Button disabled={busy} onClick={() => void run(review)}>读取最新值并核对</Button>}
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={busy || reviewRequired || !canEdit} onClick={() => void run(save)}>保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
