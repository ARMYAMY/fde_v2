import { materialKey, type MaterialRef } from "@contracts/knowledgeMaterials";

export type MaterialRow = {
  operationId:string; name:string; selected:boolean; canArchive:boolean;
} & ({status:"ready";ref:MaterialRef}|{status:"pending"|"failed"|"expired"});

export function selectedMaterials(rows:MaterialRow[]) {
  const refs:MaterialRef[] = [];
  for (const row of rows) {
    if (!row.selected) continue;
    if (row.status !== "ready") return null;
    refs.push(row.ref);
  }
  return refs.length && new Set(refs.map(materialKey)).size === refs.length ? refs : null;
}
