import { REQUIREMENT_STAGES } from "../../contracts/requirementStage";

export type RequirementOrder = "stage" | "asc" | "desc";

// Old planning records always included desc, even if nobody changed the sort.
export function requirementOrder(preference: {
  order?: unknown;
  orderExplicit?: boolean;
}): RequirementOrder {
  if (preference.order === "asc") return "asc";
  if (preference.order === "desc" && preference.orderExplicit === true)
    return "desc";
  return "stage";
}

type Card = { id: number; code: string; stage?: string | null };
const stages: readonly string[] = REQUIREMENT_STAGES;
function stageRank(stage: string | null | undefined) {
  const index = stages.indexOf(stage ?? "");
  return index < 0 ? stages.length : index;
}

// The planning model supplies ascending IDs. Keep its arrays and task groups intact.
export function orderRequirementCards<T extends Card>(
  rows: readonly T[],
  order: RequirementOrder,
  sampleStages?: ReadonlyMap<number, string>
): readonly T[] {
  if (order === "asc") return rows;
  if (order === "desc") return [...rows].reverse();
  return rows
    .map(row => ({
      row,
      rank: stageRank(sampleStages ? sampleStages.get(row.id) : row.stage),
      number: Number(row.code.match(/\d+$/)?.[0] ?? Infinity),
    }))
    .sort(
      (a, b) => a.rank - b.rank || a.number - b.number || a.row.id - b.row.id
    )
    .map(entry => entry.row);
}
