import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { createBusinessId } from "@/lib/businessId";
import type { OriginalRef } from "@contracts/knowledgeMaterials";
import type { Workspace } from "./ProjectReview";
import { draftTransport, resumeUpload, textMaterial } from "./materialInput";
import { selectedMaterials, type MaterialRow } from "./selectedMaterials";
import { MaterialSelection } from "./MaterialSelection";

type Session={draftId:string;canArchive:boolean};
type Props={value:Workspace["materials"];change:(value?:Workspace["materials"],names?:string[],canArchive?:boolean)=>void;editing:(active:boolean)=>void};
export function StagedInput({value,change,editing}:Props) {
  const {client}=trpc.useUtils();
  const [session,setSession]=useState<Session>();
  const [rows,setRows]=useState<MaterialRow[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [note,setNote]=useState("");
  const [pendingCount,setPendingCount]=useState(0);
  const [preview,setPreview]=useState("");
  const pending=useRef(new Map<string,{file:File;position:number;fromNote:boolean}>());
  const lock=useRef(false);
  const api=session && draftTransport(client.knowledgePack.materials,session.draftId,session.canArchive);
  async function run(work:()=>Promise<void>) {
    if (lock.current) return;
    lock.current=true;
    setBusy(true);
    setError("");
    try {await work();}
    catch (e) {setError(e instanceof Error ? e.message : "读取失败，请重新核对");}
    finally {lock.current=false;setBusy(false);}
  }
  async function open() {
    editing(true);
    try {
      const draft=await client.knowledgePack.currentDraft.query();
      if (!draft) throw Error("受保护上传尚未启用，仍可使用本地资料生成知识包。");
      if (value && draft.draftId!==value.draftId) throw Error("草稿已切换，请先解除原材料选择。");
      const list=await draftTransport(client.knowledgePack.materials,draft.draftId,draft.canArchive).list(value?.refs);
      setRows(list);setSession(draft);
    } catch (cause) {editing(false);throw cause;}
  }
  function edit(next:MaterialRow[]) {
    setRows(next);setPreview("");
  }
  async function refresh() {
    if (!api) return;
    const fresh=await api.list();
    const ordered=rows.flatMap(old=>{
      const row=fresh.find(r=>r.operationId===old.operationId);
      if (!row) return [];
      if (row.status==="ready" && old.status==="ready" && old.ref.kind==="staged" &&
        row.ref.kind==="staged" && old.ref.sourceId===row.ref.sourceId &&
        old.ref.version===row.ref.version && old.ref.digest===row.ref.digest)
        return [{...row,selected:old.selected,ref:old.ref} as MaterialRow];
      return [row];
    });
    edit([...ordered,...fresh.filter(row=>!rows.some(r=>r.operationId===row.operationId))]);
  }
  async function upload(files:File[],fromNote=false) {
    if (!api) return;
    if (files.length && pending.current.size) throw Error("请先处理未完成的上传。");
    if (rows.length+files.length>30) throw Error("每批最多 30 份材料");
    for (const file of files) {
      pending.current.set(createBusinessId(),{file,position:rows.length+pending.current.size,fromNote});
    }
    try {
      for (const [operationId,{file,position,fromNote:noteFile}] of pending.current) {
        await resumeUpload(api,{operationId,position,name:file.name},file);
        pending.current.delete(operationId);
        if (noteFile) setNote("");
      }
    } finally {setPendingCount(pending.current.size);await refresh();}
  }
  async function confirm() {
    if (!session) return;
    if (note.trim() || pending.current.size) throw Error("请先处理未添加的文字或未完成的上传。");
    const refs=selectedMaterials(rows)?.filter((r):r is OriginalRef=>r.kind==="staged");
    if (!refs?.length) throw Error("请先选择已就绪的材料并完成正文核对。");
    const {draftId}=session;
    const result=await client.knowledgePack.materials.preview.mutate({draftId,refs,visit:null});
    if (!preview || preview!==result.content) {setPreview(result.content);return;}
    change({draftId,refs,contentDigest:result.contentDigest},rows.filter(r=>r.selected).map(r=>r.name),session.canArchive);
    editing(false);
    setSession(undefined);setPreview("");
  }
  return <fieldset disabled={busy} className="grid min-w-0 gap-2 text-sm">
    {value && <p>已选受保护材料 {value.refs.length} 份，保存原件 {value.refs.filter(r=>r.archiveOriginal).length} 份</p>}
    {!session ? <button type="button" className="kp-link" onClick={()=>void run(open)}>
      {value?"重新核对受保护材料":"上传或恢复项目原件"}</button> : <>
      <label>上传受保护文档
        <input type="file" multiple className="block max-w-full" accept=".txt,.md,.pdf,.docx,.pptx,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
          onChange={e=>{const files=Array.from(e.target.files ?? []);e.target.value="";void run(()=>upload(files));}}/>
      </label>
      <textarea aria-label="暂存补充文字" placeholder="粘贴补充材料或校对后的转写正文" value={note} disabled={pendingCount>0}
        onChange={e=>setNote(e.target.value)}/>
      <button type="button" disabled={!note.trim()} onClick={()=>void run(()=>upload([textMaterial(note)],true))}>添加补充材料</button>
      {api && <MaterialSelection rows={rows} disabled={busy} change={edit} inspect={api.inspect}
        refresh={refresh} retry={id=>void run(async()=>{await api.retry(id);await refresh();})}/>}
      <button type="button" onClick={()=>void run(refresh)}>刷新材料状态</button>
      {pendingCount>0 && <div>
        <button type="button" onClick={()=>void run(()=>upload([]))}>查回上传记录并重试（{pendingCount}）</button>
        <button type="button" onClick={()=>{pending.current.clear();setPendingCount(0);setError("");}}>取消待上传文件</button>
      </div>}
      {preview && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{preview}</pre>}
      <button type="button" className="kp-link" onClick={()=>void run(confirm)}>{preview?"确认使用以上材料":"预览已选材料"}</button>
    </>}
    {(session || value) && <button type="button" onClick={()=>{pending.current.clear();setPendingCount(0);change();editing(false);setSession(undefined);setPreview("");setError("");}}>
      解除选择，保留暂存</button>}
    {busy && <p role="status">正在处理材料…</p>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
