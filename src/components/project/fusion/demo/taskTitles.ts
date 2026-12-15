import type { TaskTitleCheck } from "@contracts/taskTitles";
import { normalizeProjectTitle } from "../../../../../domain/project/requirementTitles";
import type { Task } from "../PlanModel";
export function sampleTaskTitleCheck(
  tasks: Task[],
  title: string,
  excludeTaskId?: number
): TaskTitleCheck {
  const matches = tasks
    .filter(
      task =>
        task.id !== excludeTaskId &&
        !task.deletedAt &&
        task.status !== "cancelled" &&
        normalizeProjectTitle(task.title) === normalizeProjectTitle(title)
    )
    .sort((a, b) => a.id - b.id)
    .map(task => ({
      id: task.id,
      code: task.code,
      title: task.title,
      version: task.version,
      requirements: task.requirements
        .filter(req => req.status !== "rejected")
        .map(({ id, code, title }) => ({ id, code, title })),
    }));
  return {
    matches,
    confirmation: JSON.stringify([
      normalizeProjectTitle(title),
      excludeTaskId ?? null,
      matches,
    ]),
  };
}
export function assertSampleTaskTitle(
  tasks: Task[],
  title: string,
  confirmation: unknown,
  excludeTaskId?: number
) {
  if (excludeTaskId === undefined && normalizeProjectTitle(title) === "新任务")
    return;
  const check = sampleTaskTitleCheck(tasks, title, excludeTaskId);
  if (check.matches.length && confirmation !== check.confirmation)
    throw Error(
      "本项目已有同名任务，或同名任务已变化；本次未保存，请重新核对后确认。"
    );
}
