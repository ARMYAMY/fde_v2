import { isCancelledError } from "@tanstack/react-query";
import type { RequirementOrder } from "../../../../domain/project/requirementOrder";
import { isBusinessDate, planDatesError } from "../../../../domain/project/planDates";
import { fusionStages as stages } from "./stages";
import { useEffect, useMemo, useRef, useState } from "react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { useProjectLocal } from "./localState";
import { isBrowserProject } from "./demo/enabled";

export type Task = RouterOutputs["projectPlan"]["list"]["unassignedTasks"][number];
export type Requirement = RouterOutputs["requirement"]["list"][number];
export type Member = RouterOutputs["projectPlan"]["list"]["members"][number];
export type PlanProps = { projectId: number; canEdit: boolean };
export { stages };
export const stageColors = [
  "#176fe4",
  "#bd5708",
  "#da286f",
  "#148346",
  "#df3038",
  "#008297",
  "#967000",
];
export const statuses = {
  not_started: "未开始",
  in_progress: "进行中",
  blocked: "受阻",
  done: "已完成",
  cancelled: "已取消",
} as const;
export type Status = keyof typeof statuses;
export function statusText(value: string) {
  return statuses[value as Status] ?? value;
}
export interface PlanningLocal {
  stages: Record<number, string>;
  collaborators: Record<number, number[]>;
  calendarAnchor?: string;
  memberColors?: Record<number, string>;
  hiddenRequirements: number[];
  hiddenTasks: number[];
  order: RequirementOrder;
  orderExplicit?: boolean;
}
export const emptyPlanning: PlanningLocal = {
  stages: {},
  collaborators: {},
  hiddenRequirements: [],
  hiddenTasks: [],
  order: "stage",
};

export function civilDay(date: Date) {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
  );
}
export function dayValue(value: string | null | undefined) {
  if (!value || !isBusinessDate(value)) return null;
  const day = Date.parse(value + "T00:00:00Z") / 86400000;
  return Number.isFinite(day) ? day : null;
}
export function fromDay(day: number) {
  return new Date(day * 86400000);
}
export function weekStart(day: number) {
  return day - ((fromDay(day).getUTCDay() + 6) % 7);
}
export function monthDay(day: number, change = 0) {
  const d = fromDay(day);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + change, 1) / 86400000;
}
export function dayLabel(day: number, mode: "short" | "long" = "short") {
  const d = fromDay(day);
  return mode === "long"
    ? d.getUTCFullYear() +
        "年" +
        (d.getUTCMonth() + 1) +
        "月" +
        d.getUTCDate() +
        "日"
    : d.getUTCMonth() + 1 + "/" + d.getUTCDate();
}
export function taskRange(task: Task) {
  if (planDatesError(task.plannedStartDate, task.plannedEndDate)) return null;
  const start = dayValue(task.plannedStartDate),
    end = dayValue(task.plannedEndDate);
  return start === null && end === null
    ? null
    : { start: start ?? end!, end: end ?? start! };
}
export function taskOverlap(task: Task, start: number, end: number) {
  const range = taskRange(task);
  return range !== null && range.start <= end && range.end >= start;
}
export function projectSchedule(
  requirements: Requirement[],
  plan: RouterOutputs["projectPlan"]["list"] | null | undefined,
  local: PlanningLocal
) {
  const sample = requirements.some(row => isBrowserProject(row.projectId));
  const hiddenReqs = new Set(sample ? local.hiddenRequirements : []);
  const hiddenTasks = new Set(sample ? local.hiddenTasks : []);
  const reqs = requirements
    .filter(row => !hiddenReqs.has(row.id))
    .sort((a, b) => a.id - b.id);
  const tasks = [
    ...(plan?.phases.flatMap(p => p.tasks) ?? []),
    ...(plan?.unassignedTasks ?? []),
  ]
    .filter(
      t =>
        !hiddenTasks.has(t.id) &&
        (!t.requirements.length ||
          t.requirements.some(r => !hiddenReqs.has(r.id)))
    )
    .sort((a, b) => a.id - b.id);
  const byRequirement = new Map<number, Task[]>();
  for (const task of tasks) {
    for (const req of task.requirements) {
      const children = byRequirement.get(req.id) ?? [];
      children.push(task);
      byRequirement.set(req.id, children);
    }
  }
  const groups = stages.map((stage, index) => {
    const rows = reqs.filter(req => {
      if (!isBrowserProject(req.projectId)) return req.stage === stage;
      // The isolated browser sample predates the shared requirement field.
      const firstTask = byRequirement.get(req.id)?.[0];
      const phase = plan?.phases.find(p => p.id === firstTask?.parentId)?.title;
      return (
        (local.stages[req.id] ??
          (phase && stages.includes(phase) ? phase : stages[0])) === stage
      );
    });
    const done = rows.filter(
      req => requirementStatus(byRequirement.get(req.id) ?? []) === "done"
    ).length;
    const firstTask = rows[0] && byRequirement.get(rows[0].id)?.[0];
    return {
      stage,
      color: stageColors[index],
      rows,
      percent: rows.length ? Math.round((100 * done) / rows.length) : 0,
      start: firstTask ? taskRange(firstTask)?.start ?? null : null,
    };
  });
  return { reqs, tasks, byRequirement, groups };
}
export function usePlanModel({ projectId, canEdit }: PlanProps) {
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const detail = trpc.project.get.useQuery({ projectId }, { retry: false });
  const reqQuery = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery(
    { projectId },
    { enabled: flags.data?.projectPlan === true, retry: false, staleTime: 0 }
  );
  const [local, setLocal] = useProjectLocal(
    projectId,
    "planning",
    emptyPlanning
  );
  // Older cards hid a requirement and its exclusively owned tasks in this browser.
  // Reveal server records again; a stored local preference never authorizes a deletion.
  useEffect(() => {
    if (!plan.data || !local.hiddenRequirements.length) return;
    const allTasks = [...plan.data.phases.flatMap(phase => phase.tasks), ...plan.data.unassignedTasks];
    try {
      setLocal(previous => {
        const hidden = new Set(previous.hiddenRequirements);
        const formerlyHidden = new Set(allTasks.filter(task =>
          task.requirements.length && task.requirements.every(req => hidden.has(req.id))
        ).map(task => task.id));
        return { ...previous, hiddenRequirements: [], hiddenTasks: previous.hiddenTasks.filter(id => !formerlyHidden.has(id)) };
      });
    } catch {
      // useProjectLocal reports a failed preference write.
    }
  }, [plan.data, local.hiddenRequirements, setLocal]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const orders = useRef(0);
  const [sorting, setSorting] = useState(false);
  const [versionMissing, setVersionMissing] = useState(false);
  const versionRead = useRef(0);
  // Drags can overlap their own readbacks, but versioned editors must wait for all of them.
  function beginOrder() {
    if (!canEdit || lock.current) return;
    orders.current++;
    setSorting(true);
    return () => {
      if (--orders.current === 0) setSorting(false);
    };
  }
  const notify = useNotify();
  const utils = trpc.useUtils();
  const { reqs, tasks, byRequirement, groups } = useMemo(
    () => projectSchedule(reqQuery.data ?? [], plan.data, local),
    [reqQuery.data, plan.data, local]
  );
  const refreshRelated = () => [
    utils.requirement.list.invalidate({ projectId }),
    utils.requirement.get.invalidate(),
    utils.requirement.history.invalidate(),
    utils.projectPlan.myTasks.invalidate(),
    utils.project.getOverview.invalidate({ projectId }),
    utils.project.list.invalidate(),
    utils.projectMemory.timeline.invalidate(),
    utils.projectMemory.progressTimeline.invalidate(),
  ];
  const refresh = () => Promise.all([
    utils.projectPlan.list.invalidate({ projectId }),
    utils.project.get.invalidate({ projectId }),
    ...refreshRelated(),
  ]);
  // An order receipt confirms the task order, not the project version used by editors.
  async function readOrderVersion() {
    const attempt = ++versionRead.current;
    const confirmed = await detail.refetch({ throwOnError: true }).then(
      result => result.isSuccess,
      () => false
    );
    if (attempt === versionRead.current) setVersionMissing(!confirmed);
  }
  async function refreshAfterOrder() {
    const [list] = await Promise.allSettled([
      utils.projectPlan.list.invalidate({ projectId }, undefined, { throwOnError: true }),
      readOrderVersion(),
      ...refreshRelated(),
    ]);
    // A later acknowledgement deliberately cancels a read of an earlier order.
    return list.status === "fulfilled" || isCancelledError(list.reason);
  }
  async function run(
    work: () => Promise<unknown>,
    success: string | null = "已保存",
    failure = "操作未完成"
  ) {
    if (!canEdit || lock.current || orders.current || versionMissing) return false;
    lock.current = true;
    setBusy(true);
    try {
      await work();
      // Read-only checks share the edit lock and have no saved changes to announce or refetch.
      if (success !== null) {
        await refresh();
        notify.success(success);
      }
      return true;
    } catch (e) {
      notify.error(
        failure,
        e instanceof Error ? e.message : "请刷新后重试"
      );
      await refresh().catch(() => undefined);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    projectId,
    reqs,
    tasks,
    byRequirement,
    taskOrders: plan.data?.taskOrders,
    groups,
    local,
    setLocal,
    busy: busy || sorting || versionMissing,
    editing: busy,
    sorting,
    versionMissing,
    readingVersion: detail.isFetching,
    readOrderVersion,
    beginOrder,
    refreshAfterOrder,
    run,
    refresh,
    projectVersion: detail.data?.project.version ?? 0,
    canManage: canEdit && detail.data?.abilities.canManage === true,
    canWrite: canEdit && detail.data?.abilities.canEdit === true,
    memoryWrite: flags.data?.projectMemoryWrite === true,
    planEnabled: flags.data?.projectPlan === true,
    members: detail.data?.members ?? [],
    phases: plan.data?.phases ?? [],
    loading:
      reqQuery.isLoading ||
      detail.isLoading ||
      flags.isLoading ||
      (flags.data?.projectPlan === true && plan.isLoading),
    // Keep the mounted editors and drafts when a background read fails.
    error: (!reqQuery.data ? reqQuery.error : null) ??
      (!detail.data ? detail.error : null) ??
      (!flags.data ? flags.error : null) ??
      (!plan.data ? plan.error : null),
  };
}
export type Model = ReturnType<typeof usePlanModel>;
export function requirementStatus(tasks: Task[]): Status {
  if (!tasks.length) return "not_started";
  const active = tasks.filter(task => task.status !== "cancelled");
  if (!active.length) return "cancelled";
  if (active.every(task => task.status === "done")) return "done";
  if (active.some(task => task.status === "blocked")) return "blocked";
  return active.some(
    task => task.status === "done" || task.status === "in_progress"
  )
    ? "in_progress"
    : "not_started";
}
export function memberName(member: Member) {
  return member.displayName || member.username;
}
export function taskPeople(task: Task, _model: Model) {
  return [
    ...(task.ownerUserId
      ? [
          {
            id: task.ownerUserId,
            name: task.ownerName || "负责人",
            role: "主负责人",
          },
        ]
      : []),
    ...(task.collaborators ?? [])
      .filter(m => m.userId !== task.ownerUserId)
      .map(m => ({ id: m.userId, name: m.displayName || m.username, role: "协作" })),
  ];
}
