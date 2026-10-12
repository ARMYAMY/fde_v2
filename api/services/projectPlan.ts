export type ProjectPlanStatus = "not_started" | "in_progress" | "blocked" | "done" | "cancelled";

export type ProjectPlanTaskLike = {
  status: string;
  progress: number;
  ownerUserId?: number | null;
  plannedEndDate?: string | null;
};

export function effectiveTaskProgress(task: ProjectPlanTaskLike) {
  if (task.status === "done") return 100;
  if (task.status === "not_started") return 0;
  return Math.max(0, Math.min(100, task.progress || 0));
}

export function calculatePhaseProgress(tasks: ProjectPlanTaskLike[]) {
  const active = tasks.filter(task => task.status !== "cancelled");
  if (!active.length) return 0;
  return Math.round(active.reduce((sum, task) => sum + effectiveTaskProgress(task), 0) / active.length);
}

export function calculatePhaseStatus(tasks: ProjectPlanTaskLike[], storedStatus = "not_started"): ProjectPlanStatus {
  if (storedStatus === "cancelled") return "cancelled";
  const active = tasks.filter(task => task.status !== "cancelled");
  if (!active.length) return "not_started";
  if (active.every(task => task.status === "done")) return "done";
  if (active.some(task => task.status === "blocked")) return "blocked";
  if (active.some(task => task.status === "in_progress" || task.status === "done")) return "in_progress";
  return "not_started";
}

export function projectPlanSummary<T extends ProjectPlanTaskLike>(phases: Array<{ title: string; status: string; tasks: T[] }>, today: string) {
  const tasks = phases.flatMap(phase => phase.tasks);
  const active = tasks.filter(task => task.status !== "cancelled");
  const total = active.length;
  const completed = active.filter(task => task.status === "done").length;
  const overdue = active.filter(task => task.plannedEndDate && task.plannedEndDate < today && task.status !== "done").length;
  const unassigned = active.filter(task => !task.ownerUserId && task.status !== "done").length;
  const overallProgress = total
    ? Math.round(active.reduce((sum, task) => sum + effectiveTaskProgress(task), 0) / total)
    : 0;
  const currentPhase = phases.find(phase => !["done", "cancelled"].includes(phase.status))?.title ?? null;
  return { total, completed, overdue, unassigned, overallProgress, currentPhase };
}
