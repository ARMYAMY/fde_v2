import { useState } from "react";
import { trpc } from "@/providers/trpc";
import type { KnowledgeSnapshot } from "@contracts/customerKnowledge";
import type { ArchiveSelection } from "@contracts/knowledgePack";
import { visitFacts } from "../../../domain/knowledge-pack/facts";

type Props={
  data:object;groupId:number|null;value?:ArchiveSelection;change:(value?:ArchiveSelection)=>void;disabled:boolean;
};
const labels={overview:"总览",profile:"画像",pain:"痛点",poc:"POC",talk:"话术",contact:"联系人",need:"核心诉求"};
export function VisitArchive({data,groupId,value,change,disabled}:Props) {
  const {client}=trpc.useUtils();
  const [current,setCurrent]=useState<KnowledgeSnapshot|null>();
  const [notice,setNotice]=useState("");
  const [waiting,setWaiting]=useState(false);
  const candidates=visitFacts(data);
  const choices=value?.choices ?? [];
  const stale=!!value && value.expectedSnapshotVersion!==current?.snapshotVersion;
  async function load() {
    setWaiting(true);
    setNotice("");
    try {
      const enabled=await client.knowledgePack.availability.query();
      if (!enabled.review || !enabled.snapshot) {
        setNotice("累计档案尚未启用，可单独保存拜访。");
        return;
      }
      if (!groupId) return setCurrent(null);
      const queries:typeof client.customerGroup & {
        knowledgeSnapshot?:{query:(input:{customerGroupId:number})=>Promise<KnowledgeSnapshot>};
      }=client.customerGroup;
      const snapshot=await queries.knowledgeSnapshot?.query({customerGroupId:groupId});
      if (!snapshot || snapshot.customerGroupId!==groupId) throw Error();
      setCurrent(snapshot);
    } catch {setNotice("暂时无法读取累计档案，请检查权限后重试。");}
    finally {setWaiting(false);}
  }
  if (!candidates.length && !value) return null;
  return <fieldset className="kp-sheet grid gap-3 text-sm" disabled={disabled || waiting}>
    <h3>同步到客户累计档案</h3>
    <p>只同步勾选的内容。修改拜访内容后请重新选择。</p>
    <div className="flex gap-3">
      <button type="button" className="kp-link" onClick={()=>void load()}>{waiting?"读取中…":"对照累计档案"}</button>
      {!!choices.length && <button type="button" onClick={()=>change()}>取消同步（{choices.length}）</button>}
    </div>
    {current===undefined && value && <ul>{value.choices.map(c=><li key={c.key}>已选 · {c.value}</li>)}</ul>}
    {notice && <p role="status">{notice}</p>}
    {current!==undefined && stale && <p role="alert">档案已更新，请取消同步并重新核对。</p>}
    {current!==undefined && !stale && candidates.map(({key,value:next,field})=>{
      const prior=current?.items.filter(item=>item.fieldKey===field) ?? [];
      const single=field==="overview" || field==="profile";
      const same=prior.some(row=>row.value===next);
      const deleted=current?.deletedSlots?.some(row=>row.fieldKey===field);
      const checked=choices.some(c=>c.key===key && c.value===next);
      return <label key={key} className="border-t pt-2 break-words whitespace-pre-wrap">
        <input type="checkbox" checked={checked} disabled={same || deleted}
          onChange={()=>{
            const selected=checked ? choices.filter(c=>c.key!==key) : [...choices,{key,value:next}];
            change(selected.length ? {expectedSnapshotVersion:current?.snapshotVersion,choices:selected} : undefined);
          }}/> {labels[field]} · {same?"已存在":deleted?"已删除，需单独核对":single && prior.length?"替换":"新增"}
        {single && prior.length>0 && <span className="block text-zinc-500">当前 · {prior[0].value}</span>}
        <span className="block">本次 · {next}</span>
      </label>;
    })}
  </fieldset>;
}
