import { trpc } from "@/providers/trpc";
import type { Workspace } from "./ProjectReview";

type Rows = NonNullable<Workspace["items"]>;
const labels = {requirement:"需求",task:"任务",risk:"风险"};

export function ProjectItems({rows,projectId,clean,change}:{
  rows:Rows; projectId?:number; clean:boolean; change:(rows:Rows)=>void;
}) {
  const requirements = trpc.requirement.list.useQuery({projectId:projectId ?? 0},
    {enabled:!!projectId && rows.some(row=>row.kind==="task"),retry:false});
  const options = rows.filter(row=>row.kind==="requirement" && row.selected);
  function edit(key:string,patch:Partial<Rows[number]>) {
    change(rows.map(row=>row.key===key ? {...row,...patch}
      : patch.selected===false && row.requirement===key ? {...row,requirement:undefined} : row));
  }
  return <div className="grid min-w-0 gap-3">
    <h3>新增需求、任务与风险</h3>
    {!clean && <p>仅展示能定位到本次原文的建议。请逐项确认，任务须关联一条需求。</p>}
    {rows.map(row=>clean ? row.selected && <p key={row.key}>{labels[row.kind]} · {row.text}</p> :
      <div key={row.key} className="grid min-w-0 gap-2 border-t pt-3">
        <label><input type="checkbox" checked={row.selected}
          onChange={e=>edit(row.key,{selected:e.target.checked})}/> 新增{labels[row.kind]}</label>
        <input className="min-w-0 rounded-md border p-2" aria-label={labels[row.kind]+"内容"}
          value={row.text} maxLength={200} onChange={e=>edit(row.key,{text:e.target.value})}/>
        <blockquote>原文 · {row.quote}</blockquote>
        {row.kind==="task" && row.selected && <label>关联需求
          <select className="w-full min-w-0 rounded-md border p-2"
            value={typeof row.requirement==="number" ? "id:"+row.requirement : row.requirement ?? ""}
            onChange={e=>edit(row.key,{requirement:e.target.value.startsWith("id:")
              ? Number(e.target.value.slice(3)) : e.target.value || undefined})}>
            <option value="">请选择本次勾选或已有的有效需求</option>
            {options.map(item=><option key={item.key} value={item.key}>本次 · {item.text}</option>)}
            {requirements.data?.filter(r=>r.status==="confirmed" || r.status==="in_progress")
              .map(r=><option key={r.id} value={"id:"+r.id}>已有 · {r.title}</option>)}
          </select>
          {requirements.isError && <button type="button" onClick={()=>void requirements.refetch()}>重新读取已有需求</button>}
        </label>}
      </div>)}
  </div>;
}
