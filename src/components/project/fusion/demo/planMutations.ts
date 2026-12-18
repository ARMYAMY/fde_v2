import { needsRequirementReason } from "../../../../../domain/project/manualRequirements";
import { assertSampleTaskTitle } from "./taskTitles";
import { mergePlanDates, planDatesError } from "../../../../../domain/project/planDates";
import type { RequirementDeletionPreview } from "@contracts/requirementDeletion";
import { requirementStatus, type Task, type Requirement } from "../PlanModel";
import { duplicateRequirementCodes } from "../../../../../domain/project/requirementTitles";

function progress(tasks: Task[]) {
  const active = tasks.filter(t => t.status !== "cancelled");
  if (!active.length) return 0;
  return Math.round(
    active.reduce(
      (total, t) =>
        total +
        (t.status === "done"
          ? 100
          : t.status === "not_started"
            ? 0
            : Math.max(0, Math.min(100, t.progress || 0))),
      0
    ) / active.length
  );
}
function summarize(
  phases: { title: string; status: string; tasks: Task[] }[],
  today: string
) {
  const active = phases
    .flatMap(p => p.tasks)
    .filter(t => !t.deletedAt && t.status !== "cancelled");
  const open = active.filter(t => t.status !== "done");
  return {
    total: active.length,
    completed: active.length - open.length,
    overdue: open.filter(t => t.plannedEndDate && t.plannedEndDate < today)
      .length,
    unassigned: open.filter(t => !t.ownerUserId).length,
    overallProgress: progress(active),
    currentPhase:
      phases.find(p => p.status !== "done" && p.status !== "cancelled")
        ?.title ?? null,
  };
}

type Draft = Record<string, unknown>;
type Member = { userId: number; displayName?: string | null; username: string };
type Phase = {
  id: number;
  title: string;
  status: string;
  progress: number;
  tasks: Task[];
};
type PlanState = {
  detail: {
    project: { id: number; version: number; ownerUserId: number };
    members: Member[];
  };
  requirements: Requirement[];
  plan: {
    phases: Phase[];
    unassignedTasks: Task[];
    summary: ReturnType<typeof summarize>;
  };
};
export function sampleDeletionPreview(state: PlanState, requirementId: number): RequirementDeletionPreview {
  const req = state.requirements.find(row => row.id === requirementId && !row.deletedAt);
  if (!req) throw Error("需求不存在或已删除");
  const tasks = [...state.plan.phases.flatMap(phase => phase.tasks), ...state.plan.unassignedTasks]
    .filter(task => !task.deletedAt && task.requirements.some(owner => owner.id === req.id))
    .sort((a, b) => a.id - b.id);
  return {
    title: req.title, taskCount: tasks.length,
    confirmation: JSON.stringify([state.detail.project.version, req.id, req.version, tasks.map(task => [task.id, task.version])]),
    blockedTasks: tasks.filter(task => task.requirements.length !== 1).map(({ code, title }) => ({ code, title })),
  };
}

export function sampleTaskDeletionPreview(state: PlanState, taskId: number) {
  const task = [...state.plan.phases.flatMap(p => p.tasks), ...state.plan.unassignedTasks].find(t => t.id === taskId && !t.deletedAt);
  if (!task) throw Error("任务不存在或已删除");
  return { title: task.title, code: task.code, requirementId: task.requirements[0]?.id ?? null,
    expectedVersion: task.version, expectedProjectVersion: state.detail.project.version,
    expectedFingerprint: "0".repeat(64) };
}

const routes = new Set([
  "projectPlan.deleteTask",
  "requirement.create",
  "requirement.deleteWithTasks",
  "requirement.update",
  "requirement.confirmAndCreateTask",
  "projectPlan.createTasks",
  "projectPlan.assignTask",
  "projectPlan.updateItem",
  "projectPlan.changeTaskStatus",
]);
const statusValues = new Set([
  "not_started",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
]);
function titleOf(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 200)
    throw Error("名称需在 1–200 字之间");
  return value.trim();
}
function matches(version: unknown, actual: number) {
  if (version !== undefined && version !== actual)
    throw Error("记录已更新，请刷新后重试");
}
function nextId(rows: { id: number }[], start: number) {
  return (
    rows.reduce((highest, row) => Math.max(highest, row.id), start - 1) + 1
  );
}
function nextCode(rows: { code: string }[], prefix: string) {
  const seq =
    Math.max(0, ...rows.map(r => Number(r.code.split("-").at(-1)) || 0)) + 1;
  return prefix + "-" + String(seq).padStart(3, "0");
}
/** The preview link supplies an isolated draft and persists it after a successful mutation. */
export function mutatePlan(
  candidate: unknown,
  path: string,
  raw: unknown,
  manualActorId?: number
): { handled: boolean; result?: unknown } {
  if (!routes.has(path)) return { handled: false };
  const state = candidate as PlanState,
    input = (raw ?? {}) as Draft;
  const { project, members } = state.detail;
  const { phases, unassignedTasks } = state.plan;
  const tasks = [...phases.flatMap(phase => phase.tasks), ...unassignedTasks];
  if (input.projectId !== undefined && input.projectId !== project.id)
    throw Error("当前项目不存在这条记录");
  matches(input.expectedProjectVersion, project.version);
  const getReq = (id: unknown) => {
    const req = state.requirements.find(r => r.id === id && !r.deletedAt);
    if (!req) throw Error("找不到关联需求");
    return req;
  };
  function withDuplicateCodes(req: Requirement) {
    return {
      ...req,
      duplicateCodes: duplicateRequirementCodes(state.requirements.filter(row => !row.deletedAt), req.title, req.id),
    };
  }
  function getPerson(id: unknown) {
    if (id === null || id === undefined) return null;
    const member = members.find(m => m.userId === id);
    if (!member) throw Error("负责人必须是项目成员");
    return member;
  }
  const owner = members.find(m => m.userId === project.ownerUserId);
  const now = new Date().toISOString();
  function makeTask(draft: Draft, req: Requirement) {
    assertSampleTaskTitle(tasks, titleOf(draft.title), draft.duplicateTitleConfirmation);
    const parentId = draft.phaseId ?? input.phaseId ?? null,
      phase = phases.find(p => p.id === parentId);
    if (parentId !== null && !phase) throw Error("阶段不存在");
    const member = getPerson(draft.ownerUserId ?? project.ownerUserId);
    const dates = mergePlanDates({}, {
      plannedStartDate: draft.plannedStartDate as string | null | undefined,
      plannedEndDate: draft.plannedEndDate as string | null | undefined,
    });
    const dateError = planDatesError(dates.plannedStartDate, dates.plannedEndDate);
    if (dateError) throw Error(dateError);
    const task = {
      id: nextId(tasks, 1001),
      code: nextCode(tasks, "TASK"),
      projectId: project.id,
      version: 1,
      itemType: "task",
      parentId: phase?.id ?? null,
      priority: "medium",
      title: titleOf(draft.title),
      status: "not_started",
      progress: 0,
      ownerUserId: member?.userId ?? null,
      ownerName: member?.displayName || member?.username || null,
      collaborators: [],
      ...dates,
      notes: null,
      blockerNote: null,
      createdAt: now,
      updatedAt: now,
      createdBy: project.ownerUserId,
      requirements: [
        { id: req.id, code: req.code, title: req.title, status: req.status },
      ],
    } as unknown as Task;
    (phase?.tasks ?? unassignedTasks).push(task);
    tasks.push(task);
    req.taskCount++;
    return task;
  }
  function updateLinks(req: Requirement) {
    for (const task of tasks)
      for (const link of task.requirements)
        if (link.id === req.id) {
          link.title = req.title;
          link.status = req.status;
        }
  }
  let result: unknown;
  if (path === "requirement.create") {
    const req = {
      id: nextId(state.requirements, 1),
      code: nextCode(state.requirements, "REQ"),
      projectId: project.id,
      title: titleOf(input.title),
      // The separate organizer sample calls mutatePlan without a manual actor.
      isManual: manualActorId !== undefined,
      status: manualActorId !== undefined ? "confirmed" : "proposed",
      confirmedBy: manualActorId ?? null,
      confirmedAt: manualActorId !== undefined ? now : null,
      priority: "medium",
      version: 1,
      taskCount: 0,
      sourceCount: 0,
      customerStatement: null,
      businessValue: null,
      ownerUserId: project.ownerUserId,
      ownerName: owner?.displayName || owner?.username || null,
      createdBy: manualActorId ?? project.ownerUserId,
      createdAt: now,
      updatedAt: now,
      confirmationNote: null,
      rejectionReason: null,
    } as unknown as Requirement;
    state.requirements.push(req);
    result = withDuplicateCodes(req);
  } else if (
    path === "requirement.update" ||
    path === "requirement.confirmAndCreateTask"
  ) {
    const req = getReq(input.requirementId);
    matches(input.expectedVersion, req.version);
    if (path === "requirement.update") {
      if (needsRequirementReason(req) && !String(input.changeReason ?? "").trim())
        throw Error("请填写变更原因");
      req.title = titleOf(input.title);
    } else {
      if (req.status !== "proposed") throw Error("需求已确认");
      if (!req.sourceCount && !String(input.confirmationNote ?? "").trim())
        throw Error("请填写需求确认说明");
      const task = makeTask(input.task as Draft, req);
      req.status = "confirmed";
      req.confirmationNote = String(input.confirmationNote ?? "");
      result = { requirementId: req.id, taskId: task.id, taskCode: task.code };
    }
    req.version++;
    updateLinks(req);
    if (path === "requirement.update") result = withDuplicateCodes(req);
  } else if (path === "requirement.deleteWithTasks") {
    const req = state.requirements.find(row => row.id === input.requirementId);
    if (!req) throw Error("需求不存在");
    if (req.deletedAt) return { handled: true, result: { status: "alreadyDeleted" } };
    const preview = sampleDeletionPreview(state, req.id);
    if (preview.blockedTasks.length || preview.confirmation !== input.confirmation)
      return { handled: true, result: { status: "changed", preview } };
    const stamp = new Date();
    req.deletedAt = stamp;
    req.version++;
    for (const task of tasks.filter(row => !row.deletedAt && row.requirements.some(owner => owner.id === req.id))) {
      task.deletedAt = stamp;
      task.version++;
    }
    result = { status: "deleted", taskCount: preview.taskCount };
  } else if (path === "projectPlan.createTasks") {
    if (!Array.isArray(input.tasks) || !input.tasks.length)
      throw Error("缺少任务");
    result = input.tasks.map((draft: Draft) => {
      if (
        !Array.isArray(draft.requirementIds) ||
        draft.requirementIds.length !== 1
      )
        throw Error("一项任务须关联一条需求");
      return makeTask(draft, getReq(draft.requirementIds[0]));
    });
  } else {
    const task = tasks.find(t => t.id === (input.itemId ?? input.taskId) && !t.deletedAt);
    if (!task) throw Error("找不到任务");
    matches(input.expectedVersion, task.version);
    if (path === "projectPlan.deleteTask") {
      task.deletedAt = new Date();
    } else if (path === "projectPlan.assignTask") {
      const member = getPerson(input.ownerUserId);
      const ids = input.collaboratorIds ?? (task.collaborators ?? []).map(person => person.userId);
      if (!Array.isArray(ids) || ids.some(id => !Number.isInteger(id) || id <= 0))
        throw Error("协作人名单无效");
      const collaborators = [...new Set(ids as number[])].sort((a, b) => a - b).map(id => {
        if (id === member?.userId) throw Error("主负责人不能同时是协作人");
        const person = getPerson(id)!;
        return { taskId: task.id, userId: id, username: person.username, displayName: person.displayName ?? null };
      });
      task.collaborators = collaborators;
      task.ownerUserId = member?.userId ?? null;
      task.ownerName = member?.displayName || member?.username || null;
    } else if (path === "projectPlan.changeTaskStatus") {
      if (!statusValues.has(String(input.status))) throw Error("任务状态无效");
      if (input.status === "blocked" && !String(input.blockerNote ?? "").trim())
        throw Error("请填写受阻原因");
      task.status = input.status as Task["status"];
      task.blockerNote =
        input.status === "blocked" ? String(input.blockerNote) : null;
      if (task.status === "done") task.progress = 100;
      else if (task.status === "not_started") task.progress = 0;
    } else {
      if (input.title !== undefined) {
        const title = titleOf(input.title);
        if (title !== task.title) assertSampleTaskTitle(tasks, title, input.duplicateTitleConfirmation, task.id);
        task.title = title;
      }
      if (input.notes !== undefined)
        task.notes = input.notes === null ? null : String(input.notes);
      if ("plannedStartDate" in input || "plannedEndDate" in input) {
        const dates = mergePlanDates(task, {
          plannedStartDate: input.plannedStartDate as string | null | undefined,
          plannedEndDate: input.plannedEndDate as string | null | undefined,
        });
        const error = planDatesError(dates.plannedStartDate, dates.plannedEndDate);
        if (error) throw Error(error);
        Object.assign(task, dates);
      }
    }
    task.version++;
    result = path === "projectPlan.updateItem" ? task : { ok: true };
  }
  for (const phase of phases) {
    const active = phase.tasks.filter(task => !task.deletedAt);
    phase.progress = progress(active);
    if (phase.status !== "cancelled")
      phase.status = requirementStatus(active);
  }
  const local = new Date();
  const today = new Date(local.getTime() - local.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  state.plan.summary = summarize(
    unassignedTasks.length
      ? [
          ...phases,
          { title: "未分阶段", status: "in_progress", tasks: unassignedTasks },
        ]
      : phases,
    today
  );
  return { handled: true, result };
}
