import { materialKey, materialSelection, type MaterialRef } from "@contracts/knowledgeMaterials";

export type MaterialRow = {
  operationId:string; name:string; selected:boolean; canArchive:boolean; position?:number; reviewRequired?:boolean;
} & ({status:"ready";ref:MaterialRef}|{status:"pending"|"failed"|"expired"});

export function selectedMaterials(rows:MaterialRow[]) {
  const refs:MaterialRef[] = [];
  for (const row of rows) {
    if (!row.selected) continue;
    if (row.status !== "ready" || row.reviewRequired ||
      (row.ref.kind === "staged" && row.ref.archiveOriginal && !row.canArchive)) return null;
    refs.push(row.ref);
  }
  return refs.length && new Set(refs.map(materialKey)).size === refs.length ? refs : null;
}

// Restore the ordered draft references against a fresh authorized list. Never silently
// shorten a selection or reuse a stale grant when a source has changed.
export function restoreSelection(rows:MaterialRow[], saved:MaterialRef[]):MaterialRow[] {
  if (!saved.length) return rows.map(row=>({...row,selected:false}));
  const available = new Map(rows.flatMap(row=>row.status === "ready"
    ? [[materialKey(row.ref),row] as const] : []));
  const selected = materialSelection.parse(saved).map(ref=>{
    const key = materialKey(ref);
    const row = available.get(key);
    if (!row || row.ref.digest !== ref.digest ||
      (ref.kind === "staged" && ref.archiveOriginal && !row.canArchive))
      throw Error("材料版本或权限已变化，请重新核对");
    available.delete(key);
    return {...row,selected:true,ref};
  });
  return [...selected,...rows.filter(row=>row.status !== "ready" || available.has(materialKey(row.ref)))
    .map(row=>({...row,selected:false}))];
}
