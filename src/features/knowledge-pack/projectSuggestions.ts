import { projectFields, proposedProjectItem, type Adoption } from "@contracts/knowledgePack";
import { reviewRecord } from "@/components/knowledge-pack/reviewFields";
import type { Workspace } from "./ProjectReview";

type Key = typeof projectFields[number];
type Option = Workspace["target"];

export function projectSuggestions(raw: unknown, source: string, target?: Option, children?:unknown): Workspace {
  const changes: Workspace["changes"] = {}, evidence: Workspace["evidence"] = {};
  const selected: Key[] = [];
  if (reviewRecord(raw)) for (const key of projectFields) {
    const item = raw[key];
    if (!reviewRecord(item) || typeof item.value !== "string" || !item.value.trim()) continue;
    changes[key] = item.value.trim();
    if (typeof item.quote === "string" && item.quote.trim() && source.includes(item.quote))
      evidence[key] = item.quote.slice(0, 500);
    if (!target?.[key] && evidence[key]) selected.push(key);
  }
  const items = Array.isArray(children) ? children.slice(0,100).flatMap((child,index)=>{
    if (!reviewRecord(child)) return [];
    const parsed = proposedProjectItem.safeParse({key:"proposal-"+index,kind:child.kind,text:child.text,quote:child.quote});
    return parsed.success && source.includes(parsed.data.quote) ? [{...parsed.data,selected:false}] : [];
  }) : [];
  return { changes, evidence, selected, omitted: [], items };
}

export function projectPayload(value: Workspace, sourceText?:string): Adoption["project"] {
  const items = value.items?.filter(row=>row.selected).map(({key,kind,text,quote,requirement})=>
    ({key,kind,text,quote,requirement}));
  if (!value.selected?.length && !items?.length && !value.materials?.refs.some(ref=>ref.archiveOriginal)) return undefined;
  const selected = value.selected ?? [];
  return {
    target: value.target ? { kind: "existing", id: value.target.id, version: value.target.version }
      : { kind: "new", name: value.projectName ?? "" },
    changes: Object.fromEntries(selected.map(key => [key, value.changes?.[key]?.trim()])),
    evidence: Object.fromEntries(selected.filter(key => value.evidence?.[key]).map(key => [key, value.evidence?.[key]])),
    sourceText, items,
  };
}
