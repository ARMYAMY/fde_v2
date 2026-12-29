/** Workbench cut-off is the server's calendar day, not the UTC date of the instant. */
export function localPlanDate(now = new Date()): string {
  const local = now.getTime() - now.getTimezoneOffset() * 60_000;
  return new Date(local).toISOString().slice(0, 10);
}

export function isTaskOverdue(
  task: { status: string; plannedEndDate?: string | null },
  today: string
): boolean {
  return !!task.plannedEndDate && task.plannedEndDate < today
    && task.status !== "done" && task.status !== "cancelled";
}
