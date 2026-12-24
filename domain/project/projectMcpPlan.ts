import { REQUIREMENT_STAGES, type RequirementStage } from "../../contracts/requirementStage";
import { planDatesError, type PlanDates } from "./planDates";
import { isTaskOverdue } from "./planTiming";
import { compareGanttRequirements } from "./requirementOrder";

type Period = { startDate: string | null; endDate: string | null };
type Window = { startDate?: string; endDate?: string };
type Requirement = { id: number; code: string; title: string; stage: RequirementStage };
type Link = { taskId: number; requirementId: number };
type Task = PlanDates & { id: number; status: string };

export function taskSchedule(task: PlanDates & { status: string }, today: string) {
  const invalidSchedule = !!planDatesError(task.plannedStartDate, task.plannedEndDate);
  const scheduled = !invalidSchedule && task.plannedStartDate !== null && task.plannedEndDate !== null;
  return {
    plannedStartDate: scheduled ? task.plannedStartDate : null,
    plannedEndDate: scheduled ? task.plannedEndDate : null,
    scheduled, invalidSchedule, overdue: scheduled && isTaskOverdue(task, today),
  };
}

export function intersects(start: string | null, end: string | null, window: Window) {
  if (!window.startDate && !window.endDate) return true;
  return start !== null && end !== null &&
    (!window.startDate || end >= window.startDate) && (!window.endDate || start <= window.endDate);
}

// As in RequirementGantt, ignore cancelled parts of a live bar. A fully
// cancelled requirement keeps its last valid range for the dashed bar.
export function barTasks<T extends { status: string }>(tasks: readonly T[]) {
  const active = tasks.filter(task => task.status !== "cancelled");
  return active.length ? active : tasks;
}

export function plannedPeriod(tasks: readonly (PlanDates & { status: string })[]): Period {
  let startDate: string | null = null;
  let endDate: string | null = null;
  for (const task of barTasks(tasks)) {
    const { plannedStartDate: start, plannedEndDate: end } = task;
    if (!start || !end || planDatesError(start, end)) continue;
    if (!startDate || start < startDate) startDate = start;
    if (!endDate || end > endDate) endDate = end;
  }
  return { startDate, endDate };
}

// The seven groups follow requirement.stage, independently of the optional
// parent phase on a task. A historical multi-link must not multiply task totals.
export function planGroups<T extends Task>(
  requirements: readonly Requirement[], tasks: readonly T[], links: readonly Link[], stage?: RequirementStage
) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const byRequirement = new Map<number, T[]>(requirements.map(req => [req.id, []]));
  const linked = new Set<number>();
  for (const link of links) {
    const task = byId.get(link.taskId);
    const group = byRequirement.get(link.requirementId);
    if (!task || !group) continue;
    group.push(task);
    linked.add(task.id);
  }

  const groups = REQUIREMENT_STAGES.filter(name => !stage || name === stage).map(name => {
    const rows = requirements.filter(req => req.stage === name).map(req => {
      const children = byRequirement.get(req.id)!;
      return { req, tasks: children, ...plannedPeriod(children) };
    });
    return { stage: name, rows };
  });
  return { groups, unlinked: stage ? [] : tasks.filter(task => !linked.has(task.id)) };
}

// Use the same UTC day indices and the same undefined sentinel as #392.
// Filtering the finished bars preserves dates even for a week between two tasks.
function dayIndex(date: string | null) {
  return date === null ? undefined : Date.parse(date + "T00:00:00Z") / 86_400_000;
}

export function ganttRows<T extends Period & { req: Requirement }>(
  groups: readonly { rows: readonly T[] }[], window: Window
) {
  return groups.flatMap(group => group.rows
    .filter(row => intersects(row.startDate, row.endDate, window))
    .map(row => ({ req: row.req, row, start: dayIndex(row.startDate), end: dayIndex(row.endDate) }))
    .sort(compareGanttRequirements)
    .map(entry => entry.row));
}
