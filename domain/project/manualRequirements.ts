// The regular card edits only the title and stage. Other fields on a formal
// requirement still require management rights, even when sent in the same patch.
export function needsRequirementReason(
  row: { status: string; isManual?: boolean },
  changes?: object
) {
  if (row.status === "proposed") return false;
  if (!row.isManual) return true;
  if (!changes) return false;
  const fields = Object.entries(changes).filter(([, value]) => value !== undefined);
  return !fields.length || fields.some(([key]) => key !== "title" && key !== "stage");
}
