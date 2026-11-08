import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Unlink,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ProjectMiniMetric, ProjectPageHeader } from "./ProjectPageChrome";

type Props = {
  projectId: number;
  projectVersion: number;
  canEdit: boolean;
  canManage: boolean;
  focusRequirementId?: number | null;
  onChanged: () => Promise<void>;
};

type Status = "not_started" | "in_progress" | "blocked" | "done" | "cancelled";

const STATUS: Record<string, { label: string; className: string }> = {
  not_started: {
    label: "未开始",
    className: "border-slate-200 bg-slate-50 text-slate-600",
  },
  in_progress: {
    label: "进行中",
    className: "border-blue-200 bg-blue-50 text-blue-700",
  },
  blocked: {
    label: "已阻塞",
    className: "border-red-200 bg-red-50 text-red-700",
  },
  done: {
    label: "已完成",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  cancelled: {
    label: "已取消",
    className: "border-slate-200 bg-slate-100 text-slate-500",
  },
};

const PRIORITY: Record<string, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

const blankTask = {
  title: "",
  description: "",
  phaseId: "",
  ownerUserId: "",
  priority: "medium",
  plannedStartDate: "",
  plannedEndDate: "",
  expectedOutcome: "",
  dependencyNote: "",
  notes: "",
  requirementIds: [] as number[],
};

const blankPhase = {
  id: null as number | null,
  version: 0,
  title: "",
  description: "",
  plannedStartDate: "",
  plannedEndDate: "",
  expectedOutcome: "",
  notes: "",
};

const blankTaskEdit = {
  id: 0,
  version: 0,
  title: "",
  description: "",
  phaseId: "",
  priority: "medium",
  plannedStartDate: "",
  plannedEndDate: "",
  estimatedDays: "",
  expectedOutcome: "",
  actualOutcome: "",
  dependencyNote: "",
  notes: "",
  status: "not_started" as Status,
  progress: 0,
  blockerNote: "",
};

export function ProjectPlanPanel({
  projectId,
  projectVersion,
  canEdit,
  canManage,
  focusRequirementId,
  onChanged,
}: Props) {
  const utils = trpc.useUtils();
  const [searchParams] = useSearchParams();
  const focusTaskId = searchParams.get("type") === "task" ? Number(searchParams.get("id")) : 0;
  const openedFocus = useRef("");
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false });
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [phaseOpen, setPhaseOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [phase, setPhase] = useState(blankPhase);
  const [task, setTask] = useState(blankTask);
  const [taskEdit, setTaskEdit] = useState(blankTaskEdit);
  const [error, setError] = useState("");

  const refresh = async () => {
    await Promise.all([
      utils.projectPlan.list.invalidate({ projectId }),
      utils.projectPlan.myTasks.invalidate(),
      utils.requirement.list.invalidate({ projectId }),
      utils.projectMemory.timeline.invalidate(),
      utils.projectMemory.progressTimeline.invalidate(),
      onChanged(),
    ]);
  };
  const run = async (work: () => Promise<unknown>, after?: () => void) => {
    setError("");
    try {
      await work();
      await refresh();
      after?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  };

  const createPhase = trpc.projectPlan.createPhase.useMutation();
  const createTasks = trpc.projectPlan.createTasks.useMutation();
  const updateItem = trpc.projectPlan.updateItem.useMutation();
  const assignTask = trpc.projectPlan.assignTask.useMutation();
  const moveTask = trpc.projectPlan.moveTask.useMutation();
  const changeStatus = trpc.projectPlan.changeTaskStatus.useMutation();
  const linkRequirement = trpc.projectPlan.linkRequirement.useMutation();
  const unlinkRequirement = trpc.projectPlan.unlinkRequirement.useMutation();

  const allTasks = useMemo(
    () => [
      ...(plan.data?.phases.flatMap(item => item.tasks) ?? []),
      ...(plan.data?.unassignedTasks ?? []),
    ],
    [plan.data]
  );
  const selectedTask =
    allTasks.find(item => item.id === selectedTaskId) ?? null;
  const history = trpc.projectPlan.eventHistory.useQuery(
    { itemId: selectedTaskId ?? 0 },
    { enabled: !!selectedTaskId, retry: false }
  );
  const confirmedRequirements = (requirements.data ?? []).filter(
    item => !["proposed", "rejected"].includes(item.status)
  );

  useEffect(() => {
    if (!focusRequirementId || !canEdit) return;
    const frame = requestAnimationFrame(() => {
      setTask(current => ({
        ...current,
        requirementIds: [focusRequirementId],
      }));
      setTaskOpen(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequirementId, canEdit]);

  useEffect(() => {
    const key = `${projectId}:${focusTaskId}`;
    if (!focusTaskId || !plan.data || openedFocus.current === key) return;
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(`project-task-${focusTaskId}`);
      if (row) { openedFocus.current = key; row.scrollIntoView({ block: "center" }); row.click(); }
    });
    return () => cancelAnimationFrame(frame);
  }, [projectId, focusTaskId, plan.data]);

  if (plan.isLoading)
    return (
      <div className="py-16 text-center text-sm text-slate-500">
        正在加载项目计划…
      </div>
    );
  if (plan.error)
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        {plan.error.message}
      </div>
    );

  const summary = plan.data?.summary ?? {
    overallProgress: 0,
    currentPhase: null,
    overdue: 0,
    unassigned: 0,
    total: 0,
    completed: 0,
  };
  const openTaskCreator = (phaseId?: number) => {
    setTask({ ...blankTask, phaseId: phaseId ? String(phaseId) : "" });
    setTaskOpen(true);
  };
  const openTaskEditor = (item: (typeof allTasks)[number]) => {
    setTaskEdit({
      id: item.id,
      version: item.version,
      title: item.title,
      description: item.description ?? "",
      phaseId: item.parentId ? String(item.parentId) : "",
      priority: item.priority,
      plannedStartDate: item.plannedStartDate ?? "",
      plannedEndDate: item.plannedEndDate ?? "",
      estimatedDays:
        item.estimatedDays == null ? "" : String(item.estimatedDays),
      expectedOutcome: item.expectedOutcome ?? "",
      actualOutcome: item.actualOutcome ?? "",
      dependencyNote: item.dependencyNote ?? "",
      notes: item.notes ?? "",
      status: item.status as Status,
      progress: item.progress,
      blockerNote: item.blockerNote ?? "",
    });
    setSelectedTaskId(item.id);
  };
  const openPhaseEditor = (
    item?: NonNullable<typeof plan.data>["phases"][number]
  ) => {
    setPhase(
      item
        ? {
            id: item.id,
            version: item.version,
            title: item.title,
            description: item.description ?? "",
            plannedStartDate: item.plannedStartDate ?? "",
            plannedEndDate: item.plannedEndDate ?? "",
            expectedOutcome: item.expectedOutcome ?? "",
            notes: item.notes ?? "",
          }
        : blankPhase
    );
    setPhaseOpen(true);
  };

  return (
    <div className="space-y-5">
      <ProjectPageHeader
        title="项目计划"
        description="阶段和任务始终可以人工维护；AI确认的内容会进入同一张表。"
        action={
          canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => openPhaseEditor()}>
                <Plus />
                新增阶段
              </Button>
              <Button onClick={() => openTaskCreator()}>
                <Plus />
                新增任务
              </Button>
            </div>
          ) : undefined
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <ProjectMiniMetric
          label="阶段"
          value={`${plan.data?.phases.length ?? 0}个`}
        />
        <ProjectMiniMetric label="任务" value={`${summary.total}项`} />
        <ProjectMiniMetric label="已完成" value={`${summary.completed}项`} />
        <ProjectMiniMetric
          label="阻塞"
          value={
            allTasks.some(item => item.status === "blocked")
              ? `${allTasks.filter(item => item.status === "blocked").length}项`
              : "暂无"
          }
          warn={allTasks.some(item => item.status === "blocked")}
        />
        <ProjectMiniMetric
          label="待分配"
          value={summary.unassigned ? `${summary.unassigned}项` : "暂无"}
          warn={summary.unassigned > 0}
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
          <span>整体完成度 · 当前阶段：{summary.currentPhase || "暂无"}</span>
          <span className="font-semibold text-slate-700">
            {summary.overallProgress}%
          </span>
        </div>
        <Progress value={summary.overallProgress} className="mt-2 h-2" />
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {!plan.data?.phases.length && !plan.data?.unassignedTasks.length ? (
        <Card>
          <CardContent className="py-16 text-center">
            <CalendarDays className="mx-auto h-10 w-10 text-slate-300" />
            <h3 className="mt-3 font-semibold text-slate-800">
              还没有项目计划
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              先建立一个阶段，再把已确认需求拆成具体任务。
            </p>
            {canEdit && (
              <Button className="mt-5" onClick={() => openPhaseEditor()}>
                <Plus />
                创建第一个阶段
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {plan.data?.phases.map((item, phaseIndex) => {
            const isCollapsed = collapsed.has(item.id);
            return (
              <Card
                key={item.id}
                className="overflow-hidden rounded-2xl border-slate-200 shadow-sm"
              >
                <div className="flex flex-col gap-4 border-b bg-slate-50/80 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    className="flex min-w-0 items-center gap-3 text-left"
                    onClick={() =>
                      setCollapsed(current => {
                        const next = new Set(current);
                        if (next.has(item.id)) next.delete(item.id);
                        else next.add(item.id);
                        return next;
                      })
                    }
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white">
                      {phaseIndex + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-bold text-slate-900">
                        {item.title}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        <DateRange
                          start={item.plannedStartDate}
                          end={item.plannedEndDate}
                        />
                        · {item.tasks.length}项任务
                      </span>
                    </span>
                  </button>
                  <div className="flex flex-wrap items-center gap-3">
                    <StatusBadge status={item.status} />
                    <div className="flex items-center gap-2">
                      <Progress value={item.progress} className="h-2 w-24" />
                      <span className="text-xs tabular-nums text-slate-500">
                        {item.progress}%
                      </span>
                    </div>
                    {canEdit && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openTaskCreator(item.id)}
                        >
                          <Plus />
                          添加任务
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="编辑阶段"
                          onClick={() => openPhaseEditor(item)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <Table className="min-w-[1180px]">
                      <TableHeader className="bg-white">
                        <TableRow>
                          <TableHead className="pl-4">任务编号</TableHead>
                          <TableHead className="min-w-[240px]">
                            任务名称
                          </TableHead>
                          <TableHead>负责人</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>优先级</TableHead>
                          <TableHead className="min-w-[150px]">进度</TableHead>
                          <TableHead>计划时间</TableHead>
                          <TableHead>关联需求</TableHead>
                          <TableHead className="w-[110px]">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {item.tasks.length ? (
                          item.tasks.map((taskItem, taskIndex) => (
                            <TaskRow
                              key={`task-${taskItem.id}`}
                              number={`${phaseIndex + 1}.${taskIndex + 1}`}
                              task={taskItem}
                              onOpen={() => openTaskEditor(taskItem)}
                              canEdit={canEdit}
                            />
                          ))
                        ) : (
                          <TableRow>
                            <TableCell
                              colSpan={9}
                              className="py-8 text-center text-sm text-slate-400"
                            >
                              这个阶段还没有任务
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Card>
            );
          })}
          {!!plan.data?.unassignedTasks.length && (
            <Card className="overflow-hidden rounded-2xl border-amber-200 shadow-sm">
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-3">
                <h3 className="font-bold text-amber-900">待安排阶段的任务</h3>
                <p className="mt-1 text-xs text-amber-700">
                  请将这些任务移入具体项目阶段，便于持续跟踪。
                </p>
              </div>
              <div className="overflow-x-auto">
                <Table className="min-w-[1180px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4">任务编号</TableHead>
                      <TableHead className="min-w-[240px]">任务名称</TableHead>
                      <TableHead>负责人</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>优先级</TableHead>
                      <TableHead className="min-w-[150px]">进度</TableHead>
                      <TableHead>计划时间</TableHead>
                      <TableHead>关联需求</TableHead>
                      <TableHead className="w-[110px]">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plan.data?.unassignedTasks.map((taskItem, index) => (
                      <TaskRow
                        key={`orphan-${taskItem.id}`}
                        number={`—.${index + 1}`}
                        task={taskItem}
                        onOpen={() => openTaskEditor(taskItem)}
                        canEdit={canEdit}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
          )}
        </div>
      )}

      <Sheet open={phaseOpen} onOpenChange={setPhaseOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {phase.id ? "编辑项目阶段" : "新增项目阶段"}
            </SheetTitle>
            <SheetDescription>
              阶段用于组织任务，完成度将由子任务自动计算。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              阶段名称
              <Input
                className="mt-1"
                value={phase.title}
                onChange={event =>
                  setPhase(v => ({ ...v, title: event.target.value }))
                }
                placeholder="例如：需求确认"
              />
            </label>
            <label className="block text-sm font-medium">
              阶段说明
              <Textarea
                className="mt-1"
                value={phase.description}
                onChange={event =>
                  setPhase(v => ({ ...v, description: event.target.value }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                计划开始
                <Input
                  type="date"
                  className="mt-1"
                  value={phase.plannedStartDate}
                  onChange={event =>
                    setPhase(v => ({
                      ...v,
                      plannedStartDate: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="text-sm font-medium">
                计划完成
                <Input
                  type="date"
                  className="mt-1"
                  value={phase.plannedEndDate}
                  onChange={event =>
                    setPhase(v => ({
                      ...v,
                      plannedEndDate: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              预期阶段成果
              <Textarea
                className="mt-1"
                value={phase.expectedOutcome}
                onChange={event =>
                  setPhase(v => ({ ...v, expectedOutcome: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              备注
              <Textarea
                className="mt-1"
                value={phase.notes}
                onChange={event =>
                  setPhase(v => ({ ...v, notes: event.target.value }))
                }
              />
            </label>
            <Button
              className="w-full"
              disabled={
                !phase.title.trim() ||
                createPhase.isPending ||
                updateItem.isPending
              }
              onClick={() =>
                run(
                  () =>
                    phase.id
                      ? updateItem.mutateAsync({
                          itemId: phase.id,
                          expectedVersion: phase.version,
                          expectedProjectVersion: projectVersion,
                          title: phase.title,
                          description: phase.description || null,
                          plannedStartDate: phase.plannedStartDate || null,
                          plannedEndDate: phase.plannedEndDate || null,
                          expectedOutcome: phase.expectedOutcome || null,
                          notes: phase.notes || null,
                        })
                      : createPhase.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          title: phase.title,
                          description: phase.description || null,
                          plannedStartDate: phase.plannedStartDate || null,
                          plannedEndDate: phase.plannedEndDate || null,
                          expectedOutcome: phase.expectedOutcome || null,
                          notes: phase.notes || null,
                        }),
                  () => {
                    setPhaseOpen(false);
                    setPhase(blankPhase);
                  }
                )
              }
            >
              {phase.id ? "保存阶段修改" : "创建阶段"}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={taskOpen} onOpenChange={setTaskOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>新增执行任务</SheetTitle>
            <SheetDescription>
              任务可以关联一条或多条已确认需求，并分配给项目成员。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              任务名称
              <Input
                className="mt-1"
                value={task.title}
                onChange={event =>
                  setTask(v => ({ ...v, title: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              任务说明
              <Textarea
                className="mt-1"
                value={task.description}
                onChange={event =>
                  setTask(v => ({ ...v, description: event.target.value }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                所属阶段
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={task.phaseId}
                  onChange={event =>
                    setTask(v => ({ ...v, phaseId: event.target.value }))
                  }
                >
                  <option value="">暂不分阶段</option>
                  {plan.data?.phases.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-medium">
                负责人
                <select
                  disabled={!canManage}
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3 disabled:bg-slate-50"
                  value={task.ownerUserId}
                  onChange={event =>
                    setTask(v => ({ ...v, ownerUserId: event.target.value }))
                  }
                >
                  <option value="">待分配</option>
                  {plan.data?.members.map(member => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName || member.username}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                计划开始
                <Input
                  type="date"
                  className="mt-1"
                  value={task.plannedStartDate}
                  onChange={event =>
                    setTask(v => ({
                      ...v,
                      plannedStartDate: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="text-sm font-medium">
                计划完成
                <Input
                  type="date"
                  className="mt-1"
                  value={task.plannedEndDate}
                  onChange={event =>
                    setTask(v => ({ ...v, plannedEndDate: event.target.value }))
                  }
                />
              </label>
            </div>
            <label className="block text-sm font-medium">
              优先级
              <select
                className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                value={task.priority}
                onChange={event =>
                  setTask(v => ({ ...v, priority: event.target.value }))
                }
              >
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              预期成果
              <Textarea
                className="mt-1"
                value={task.expectedOutcome}
                onChange={event =>
                  setTask(v => ({ ...v, expectedOutcome: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              依赖与前置条件
              <Textarea
                className="mt-1"
                value={task.dependencyNote}
                onChange={event =>
                  setTask(v => ({ ...v, dependencyNote: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              备注
              <Textarea
                className="mt-1"
                value={task.notes}
                onChange={event =>
                  setTask(v => ({ ...v, notes: event.target.value }))
                }
              />
            </label>
            {!!confirmedRequirements.length && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">关联需求</legend>
                <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg border p-3">
                  {confirmedRequirements.map(item => (
                    <label
                      key={item.id}
                      className="flex items-start gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={task.requirementIds.includes(item.id)}
                        onChange={event =>
                          setTask(v => ({
                            ...v,
                            requirementIds: event.target.checked
                              ? [...v.requirementIds, item.id]
                              : v.requirementIds.filter(id => id !== item.id),
                          }))
                        }
                      />
                      <span>
                        <strong>{item.code}</strong> {item.title}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <Button
              className="w-full"
              disabled={!task.title.trim() || createTasks.isPending}
              onClick={() =>
                run(
                  () =>
                    createTasks.mutateAsync({
                      projectId,
                      phaseId: task.phaseId ? Number(task.phaseId) : null,
                      expectedProjectVersion: projectVersion,
                      tasks: [
                        {
                          title: task.title,
                          description: task.description || null,
                          ownerUserId: task.ownerUserId
                            ? Number(task.ownerUserId)
                            : null,
                          priority: task.priority as "high" | "medium" | "low",
                          plannedStartDate: task.plannedStartDate || null,
                          plannedEndDate: task.plannedEndDate || null,
                          expectedOutcome: task.expectedOutcome || null,
                          dependencyNote: task.dependencyNote || null,
                          notes: task.notes || null,
                          requirementIds: task.requirementIds,
                        },
                      ],
                    }),
                  () => {
                    setTaskOpen(false);
                    setTask(blankTask);
                  }
                )
              }
            >
              创建任务
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={!!selectedTask}
        onOpenChange={open => !open && setSelectedTaskId(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {selectedTask && (
            <>
              <SheetHeader>
                <SheetTitle>
                  {selectedTask.code} {selectedTask.title}
                </SheetTitle>
                <SheetDescription>
                  查看任务执行情况、关联需求并更新负责人或状态。
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-5 px-4 pb-8">
                {canEdit ? (
                  <section className="space-y-4 rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center gap-2">
                      <Pencil className="h-4 w-4 text-slate-500" />
                      <h4 className="font-semibold">编辑任务信息</h4>
                    </div>
                    <label className="block text-sm font-medium">
                      任务名称
                      <Input
                        className="mt-1"
                        value={taskEdit.title}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            title: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      任务说明
                      <Textarea
                        className="mt-1"
                        value={taskEdit.description}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            description: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-sm font-medium">
                        所属阶段
                        <select
                          className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                          value={taskEdit.phaseId}
                          onChange={event =>
                            setTaskEdit(v => ({
                              ...v,
                              phaseId: event.target.value,
                            }))
                          }
                        >
                          <option value="">待安排阶段</option>
                          {plan.data?.phases.map(item => (
                            <option key={item.id} value={item.id}>
                              {item.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm font-medium">
                        优先级
                        <select
                          className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                          value={taskEdit.priority}
                          onChange={event =>
                            setTaskEdit(v => ({
                              ...v,
                              priority: event.target.value,
                            }))
                          }
                        >
                          <option value="high">高</option>
                          <option value="medium">中</option>
                          <option value="low">低</option>
                        </select>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-sm font-medium">
                        计划开始
                        <Input
                          type="date"
                          className="mt-1"
                          value={taskEdit.plannedStartDate}
                          onChange={event =>
                            setTaskEdit(v => ({
                              ...v,
                              plannedStartDate: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label className="text-sm font-medium">
                        计划完成
                        <Input
                          type="date"
                          className="mt-1"
                          value={taskEdit.plannedEndDate}
                          onChange={event =>
                            setTaskEdit(v => ({
                              ...v,
                              plannedEndDate: event.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                    <label className="block text-sm font-medium">
                      预计工作天数
                      <Input
                        type="number"
                        min={0}
                        max={999}
                        className="mt-1"
                        value={taskEdit.estimatedDays}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            estimatedDays: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      预期成果
                      <Textarea
                        className="mt-1"
                        value={taskEdit.expectedOutcome}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            expectedOutcome: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      依赖与前置条件
                      <Textarea
                        className="mt-1"
                        value={taskEdit.dependencyNote}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            dependencyNote: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      备注
                      <Textarea
                        className="mt-1"
                        value={taskEdit.notes}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            notes: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <Button
                      className="w-full"
                      disabled={
                        !taskEdit.title.trim() ||
                        updateItem.isPending ||
                        moveTask.isPending
                      }
                      onClick={() =>
                        run(async () => {
                          const targetPhaseId = taskEdit.phaseId
                            ? Number(taskEdit.phaseId)
                            : null;
                          if (targetPhaseId !== selectedTask.parentId) {
                            await moveTask.mutateAsync({
                              taskId: selectedTask.id,
                              targetPhaseId,
                              expectedVersion: selectedTask.version,
                              expectedProjectVersion: projectVersion,
                            });
                            await refresh();
                            return;
                          }
                          await updateItem.mutateAsync({
                            itemId: selectedTask.id,
                            expectedVersion: selectedTask.version,
                            expectedProjectVersion: projectVersion,
                            title: taskEdit.title,
                            description: taskEdit.description || null,
                            priority: taskEdit.priority as
                              "high" | "medium" | "low",
                            plannedStartDate: taskEdit.plannedStartDate || null,
                            plannedEndDate: taskEdit.plannedEndDate || null,
                            estimatedDays: taskEdit.estimatedDays
                              ? Number(taskEdit.estimatedDays)
                              : null,
                            expectedOutcome: taskEdit.expectedOutcome || null,
                            actualOutcome: taskEdit.actualOutcome || null,
                            dependencyNote: taskEdit.dependencyNote || null,
                            notes: taskEdit.notes || null,
                          });
                        })
                      }
                    >
                      保存任务信息
                    </Button>
                    {taskEdit.phaseId !==
                      (selectedTask.parentId
                        ? String(selectedTask.parentId)
                        : "") && (
                      <p className="text-xs text-amber-700">
                        本次先调整所属阶段；保存后可继续修改其他字段，避免并发覆盖。
                      </p>
                    )}
                  </section>
                ) : (
                  <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
                    <div>
                      <p className="text-xs text-slate-500">负责人</p>
                      <p className="mt-1 font-medium">
                        {selectedTask.ownerName || "待分配"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">计划时间</p>
                      <p className="mt-1 font-medium">
                        <DateRange
                          start={selectedTask.plannedStartDate}
                          end={selectedTask.plannedEndDate}
                        />
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">状态</p>
                      <div className="mt-1">
                        <StatusBadge status={selectedTask.status} />
                      </div>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">优先级</p>
                      <p className="mt-1 font-medium">
                        {PRIORITY[selectedTask.priority] ??
                          selectedTask.priority}
                      </p>
                    </div>
                  </div>
                )}
                <section>
                  <h4 className="text-sm font-semibold">关联需求</h4>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {selectedTask.requirements.length ? (
                      selectedTask.requirements.map(item => (
                        <Badge
                          key={item.id}
                          variant="secondary"
                          className="gap-1"
                        >
                          {item.code} {item.title}
                          {canEdit && (
                            <button
                              aria-label={`解除${item.code}关联`}
                              onClick={() =>
                                run(() =>
                                  unlinkRequirement.mutateAsync({
                                    taskId: selectedTask.id,
                                    requirementId: item.id,
                                    expectedProjectVersion: projectVersion,
                                  })
                                )
                              }
                            >
                              <Unlink className="h-3 w-3" />
                            </button>
                          )}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-sm text-slate-400">暂未关联</span>
                    )}
                  </div>
                  {canEdit && (
                    <select
                      className="mt-3 h-9 w-full rounded-md border bg-white px-3 text-sm"
                      defaultValue=""
                      onChange={event => {
                        if (event.target.value)
                          run(() =>
                            linkRequirement.mutateAsync({
                              taskId: selectedTask.id,
                              requirementId: Number(event.target.value),
                              expectedProjectVersion: projectVersion,
                            })
                          );
                      }}
                    >
                      <option value="">关联其他已确认需求…</option>
                      {confirmedRequirements
                        .filter(
                          req =>
                            !selectedTask.requirements.some(
                              link => link.id === req.id
                            )
                        )
                        .map(req => (
                          <option key={req.id} value={req.id}>
                            {req.code} {req.title}
                          </option>
                        ))}
                    </select>
                  )}
                </section>
                {canManage && (
                  <section>
                    <h4 className="text-sm font-semibold">任务负责人</h4>
                    <select
                      className="mt-2 h-10 w-full rounded-md border bg-white px-3"
                      value={selectedTask.ownerUserId ?? ""}
                      onChange={event =>
                        run(() =>
                          assignTask.mutateAsync({
                            taskId: selectedTask.id,
                            ownerUserId: event.target.value
                              ? Number(event.target.value)
                              : null,
                            expectedVersion: selectedTask.version,
                            expectedProjectVersion: projectVersion,
                          })
                        )
                      }
                    >
                      <option value="">待分配</option>
                      {plan.data?.members.map(member => (
                        <option key={member.userId} value={member.userId}>
                          {member.displayName || member.username}
                        </option>
                      ))}
                    </select>
                  </section>
                )}
                <section className="space-y-3">
                  <h4 className="text-sm font-semibold">更新执行状态</h4>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        "not_started",
                        "in_progress",
                        "blocked",
                        "done",
                      ] as Status[]
                    ).map(status => (
                      <Button
                        key={status}
                        variant={
                          taskEdit.status === status ? "default" : "outline"
                        }
                        disabled={changeStatus.isPending}
                        onClick={() =>
                          setTaskEdit(v => ({
                            ...v,
                            status,
                            progress:
                              status === "done"
                                ? 100
                                : status === "not_started"
                                  ? 0
                                  : v.progress,
                          }))
                        }
                      >
                        {STATUS[status].label}
                      </Button>
                    ))}
                  </div>
                  {!["not_started", "done"].includes(taskEdit.status) && (
                    <label className="block text-sm font-medium">
                      完成进度（%）
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        className="mt-1"
                        value={taskEdit.progress}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            progress: Math.max(
                              0,
                              Math.min(100, Number(event.target.value))
                            ),
                          }))
                        }
                      />
                    </label>
                  )}
                  {taskEdit.status === "blocked" && (
                    <label className="block text-sm font-medium">
                      阻塞原因
                      <Textarea
                        className="mt-1"
                        value={taskEdit.blockerNote}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            blockerNote: event.target.value,
                          }))
                        }
                      />
                    </label>
                  )}
                  {taskEdit.status === "done" && (
                    <label className="block text-sm font-medium">
                      实际成果
                      <Textarea
                        className="mt-1"
                        value={taskEdit.actualOutcome}
                        onChange={event =>
                          setTaskEdit(v => ({
                            ...v,
                            actualOutcome: event.target.value,
                          }))
                        }
                      />
                    </label>
                  )}
                  {canEdit && (
                    <Button
                      variant="outline"
                      className="w-full"
                      disabled={
                        changeStatus.isPending ||
                        (taskEdit.status === "blocked" &&
                          !taskEdit.blockerNote.trim())
                      }
                      onClick={() =>
                        run(() =>
                          changeStatus.mutateAsync({
                            taskId: selectedTask.id,
                            status: taskEdit.status,
                            progress: taskEdit.progress,
                            expectedVersion: selectedTask.version,
                            expectedProjectVersion: projectVersion,
                            blockerNote:
                              taskEdit.status === "blocked"
                                ? taskEdit.blockerNote
                                : null,
                            actualOutcome:
                              taskEdit.status === "done"
                                ? taskEdit.actualOutcome || null
                                : undefined,
                          })
                        )
                      }
                    >
                      保存执行状态
                    </Button>
                  )}
                </section>
                {selectedTask.blockerNote && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                    阻塞原因：{selectedTask.blockerNote}
                  </div>
                )}
                <section>
                  <h4 className="text-sm font-semibold">操作记录</h4>
                  <div className="mt-2 space-y-2">
                    {history.isLoading ? (
                      <p className="text-sm text-slate-400">正在加载…</p>
                    ) : history.data?.length ? (
                      history.data.map(row => (
                        <div
                          key={row.event.id}
                          className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-sm"
                        >
                          <div className="flex justify-between gap-3">
                            <span>{eventLabel(row.event.eventType)}</span>
                            <span className="text-xs text-slate-400">
                              {row.event.createdAt
                                ? new Date(row.event.createdAt).toLocaleString(
                                    "zh-CN",
                                    { hour12: false }
                                  )
                                : "—"}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-500">
                            {row.actorName}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-slate-400">暂无操作记录</p>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function TaskRow({
  number,
  task,
  onOpen,
  canEdit,
}: {
  number: string;
  task: {
    id: number;
    code: string;
    title: string;
    ownerName: string | null;
    plannedStartDate: string | null;
    plannedEndDate: string | null;
    status: string;
    progress: number;
    priority: string;
    requirements: Array<{ id: number; code: string; title: string }>;
  };
  onOpen: () => void;
  canEdit: boolean;
}) {
  return (
    <TableRow id={`project-task-${task.id}`} className="cursor-pointer bg-white" onClick={onOpen}>
      <TableCell className="pl-4">
        <p className="font-mono text-xs font-semibold text-slate-500">
          {task.code}
        </p>
        <p className="mt-1 text-[10px] tabular-nums text-slate-300">{number}</p>
      </TableCell>
      <TableCell>
        <p className="font-medium text-slate-800">{task.title}</p>
      </TableCell>
      <TableCell>
        {task.ownerName || <span className="text-amber-600">待分配</span>}
      </TableCell>
      <TableCell>
        <StatusBadge status={task.status} />
      </TableCell>
      <TableCell>
        <PriorityBadge priority={task.priority} />
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Progress value={task.progress} className="h-2 w-24" />
          <span className="text-xs tabular-nums text-slate-500">
            {task.progress}%
          </span>
        </div>
      </TableCell>
      <TableCell className="text-sm text-slate-600">
        <DateRange start={task.plannedStartDate} end={task.plannedEndDate} />
      </TableCell>
      <TableCell>
        <div className="flex max-w-[220px] flex-wrap gap-1">
          {task.requirements.slice(0, 2).map(item => (
            <Badge key={item.id} variant="outline" className="font-normal">
              {item.code}
            </Badge>
          ))}
          {task.requirements.length > 2 && (
            <span className="text-xs text-slate-400">
              +{task.requirements.length - 2}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell>
        <Button
          size="sm"
          variant="ghost"
          onClick={event => {
            event.stopPropagation();
            onOpen();
          }}
        >
          {canEdit ? "编辑" : "查看"}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function PriorityBadge({ priority }: { priority: string }) {
  const value = {
    high: {
      label: "高",
      className: "border-red-200 bg-red-50 text-red-700",
    },
    medium: {
      label: "中",
      className: "border-amber-200 bg-amber-50 text-amber-700",
    },
    low: {
      label: "低",
      className: "border-slate-200 bg-slate-50 text-slate-600",
    },
  }[priority] ?? {
    label: PRIORITY[priority] ?? priority,
    className: "border-slate-200 bg-slate-50 text-slate-600",
  };
  return (
    <Badge variant="outline" className={value.className}>
      {value.label}
    </Badge>
  );
}

function eventLabel(eventType: string) {
  return (
    (
      {
        created: "创建任务",
        updated: "修改任务信息",
        assigned: "分配负责人",
        unassigned: "取消负责人",
        moved: "调整所属阶段",
        status_changed: "更新执行状态",
      } as Record<string, string>
    )[eventType] ?? eventType
  );
}

function StatusBadge({ status }: { status: string }) {
  const value = STATUS[status] ?? {
    label: status,
    className: "border-slate-200 bg-slate-50 text-slate-600",
  };
  return (
    <Badge variant="outline" className={value.className}>
      {value.label}
    </Badge>
  );
}

function DateRange({
  start,
  end,
}: {
  start?: string | null;
  end?: string | null;
}) {
  if (!start && !end) return <>未设置</>;
  const short = (value?: string | null) =>
    value ? value.slice(5).replace("-", "/") : "—";
  return (
    <>
      {short(start)}—{short(end)}
    </>
  );
}
