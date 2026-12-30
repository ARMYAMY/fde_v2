// A blocked project is still active. The workbench has a separate block action.
export function statusPatch(status: "active" | "on_hold" | "completed", now: Date) {
  return { status, isBlocked: 0, completedAt: status === "completed" ? now : null };
}

export function overviewSnapshot(row: Record<string, unknown>, fields: readonly string[]) {
  return Object.fromEntries(["version", ...fields].map(key => [key, row[key]]));
}
