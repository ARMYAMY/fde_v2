import { projectFields, type Adoption } from "@contracts/knowledgePack";
import { reviewRecord } from "@/components/knowledge-pack/reviewFields";
import type { Workspace } from "./ProjectReview";

type Key = typeof projectFields[number];
type Option = Workspace["target"];

export function projectSuggestions(raw: unknown, source: string, target?: Option): Workspace {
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
  return { changes, evidence, selected, omitted: [] };
}

export function projectPayload(value: Workspace): Adoption["project"] {
  if (!value.selected?.length) return undefined;
  return {
    target: value.target ? { kind: "existing", id: value.target.id, version: value.target.version }
      : { kind: "new", name: value.projectName ?? "" },
    changes: Object.fromEntries(value.selected.map(key => [key, value.changes?.[key]?.trim()])),
    evidence: Object.fromEntries(value.selected.filter(key => value.evidence?.[key]).map(key => [key, value.evidence?.[key]])),
  };
}
