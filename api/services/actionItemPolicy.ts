import type { ActionItemStatus } from "@contracts/visitAnalysis";

export type TaskActor = { id: number; role: string };
export type ManageableTask = {
  assigneeUserId: number | null;
  assignedBy: number | null;
  createdBy: number | null;
};

export function canManageTask(actor: TaskActor, task: ManageableTask): boolean {
  if (actor.role === "admin") return true;
  if (task.assigneeUserId == null) return true;
  return (
    task.assigneeUserId === actor.id ||
    task.assignedBy === actor.id ||
    task.createdBy === actor.id
  );
}

export function taskOverdueDays(
  dueDate: string | null,
  status: string,
  nowMs = Date.now()
): number | null {
  if (!dueDate || (status !== "open" && status !== "in_progress")) return null;
  const due = new Date(`${dueDate}T23:59:59.999`).getTime();
  if (Number.isNaN(due) || due >= nowMs) return null;
  return Math.max(1, Math.ceil((nowMs - due) / 86400000));
}

export function completedAtForStatus(status: ActionItemStatus): Date | null {
  return status === "done" ? new Date() : null;
}

