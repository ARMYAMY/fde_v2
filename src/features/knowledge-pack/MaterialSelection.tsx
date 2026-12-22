import type { MaterialRow } from "./selectedMaterials";

export function MaterialSelection({rows,change,retry,disabled}:{
  rows:MaterialRow[];change:(next:MaterialRow[])=>void;retry:(operationId:string)=>void;disabled:boolean;
}) {
  function move(index:number,offset:number) {
    const next = rows.slice();
    const [item] = next.splice(index,1);
    next.splice(index+offset,0,item);
    change(next);
  }
  return <fieldset disabled={disabled} className="grid min-w-0 gap-2">
    <legend className="font-medium">材料与入档范围</legend>
    <p className="text-xs text-zinc-600">按清单顺序整理。仅勾选使用时只引用正文，保存原件需单独选择。</p>
    {rows.map((row,i) => <div key={row.operationId} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
      <label className="min-w-0 break-all"><input type="checkbox" checked={row.selected}
        onChange={() => change(rows.map(r => r === row ? {...r,selected:!r.selected,
          ...(r.status === "ready" && r.ref.kind === "staged" ? {ref:{...r.ref,archiveOriginal:false}} : {})} : r))}/> 使用 {row.name}</label>
      <span>{row.status === "ready" ? "第 "+row.ref.version+" 版" :
        row.status === "pending" ? "处理中" : row.status === "expired" ? "已失效，请重新选择" : "解析失败"}</span>
      {row.status === "ready" && row.ref.kind === "staged" && row.canArchive &&
        <label><input disabled={!row.selected} type="checkbox" checked={row.ref.archiveOriginal}
          onChange={() => change(rows.map(r => r === row && r.status === "ready" && r.ref.kind === "staged"
            ? {...r,ref:{...r.ref,archiveOriginal:!r.ref.archiveOriginal}} : r))}/> 保存原件</label>}
      {row.status === "failed" && <button type="button" onClick={() => retry(row.operationId)}>重试此件</button>}
      <button type="button" disabled={!i} onClick={() => move(i,-1)}>上移</button>
      <button type="button" disabled={i===rows.length-1} onClick={() => move(i,1)}>下移</button>
    </div>)}
  </fieldset>;
}
