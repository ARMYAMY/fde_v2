import { useState } from "react";
import { CheckCircle2, Link2, Pencil, Plus, Sparkles } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
import { ProjectOriginBadge, ProjectPageHeader } from "./ProjectPageChrome";

type Member = {
  userId: number;
  username: string;
  displayName: string | null;
  role: string;
};
type Props = {
  projectId: number;
  projectVersion: number;
  canEdit: boolean;
  canManage: boolean;
  projectPlanEnabled: boolean;
  members: Member[];
  focusId?: number | null;
  onChanged: () => Promise<void>;
};
type ArrangeRequirement = {
  status: string;
  id: number;
  ownerUserId: number | null;
  title: string;
  customerStatement: string | null;
  priority: string;
  businessValue: string | null;
};
type EditRequirement = ArrangeRequirement & {
  version: number;
};

const STATUS: Record<string, { label: string; className: string }> = {
  proposed: {
    label: "待确认",
    className: "border-amber-200 bg-amber-50 text-amber-700",
  },
  confirmed: {
    label: "已确认",
    className: "border-blue-200 bg-blue-50 text-blue-700",
  },
  in_progress: {
    label: "实现中",
    className: "border-purple-200 bg-purple-50 text-purple-700",
  },
  delivered: {
    label: "已交付",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  rejected: {
    label: "已拒绝",
    className: "border-slate-200 bg-slate-100 text-slate-500",
  },
};
function canAddLinkedTask(status: string) {
  return status === "confirmed" || status === "in_progress";
}

const PRIORITY: Record<string, { label: string; className: string }> = {
  high: { label: "高", className: "bg-red-50 text-red-700" },
  medium: { label: "中", className: "bg-amber-50 text-amber-700" },
  low: { label: "低", className: "bg-slate-100 text-slate-600" },
};

export function ProjectRequirementsTable(props: Props) {
  const utils = trpc.useUtils();
  const query = trpc.requirement.list.useQuery(
    { projectId: props.projectId },
    { retry: false }
  );
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId: props.projectId, includeArchived: false },
    { retry: false }
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [arrangeMode, setArrangeMode] = useState<"confirm" | "task" | null>(
    null
  );
  const arrangeOpen = arrangeMode !== null;
  const confirming = arrangeMode === "confirm";
  const [taskNotice, setTaskNotice] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(
    props.focusId ?? null
  );
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    title: "",
    customerStatement: "",
    businessValue: "",
    priority: "medium",
    ownerUserId: "",
  });
  const [editForm, setEditForm] = useState({
    id: 0,
    version: 0,
    status: "proposed",
    title: "",
    customerStatement: "",
    businessValue: "",
    priority: "medium",
    ownerUserId: "",
    changeReason: "",
  });
  const [arrange, setArrange] = useState({
    projectVersion: props.projectVersion,
    confirmationNote: "",
    requirementOwnerUserId: "",
    title: "",
    description: "",
    phaseId: "",
    ownerUserId: "",
    priority: "medium",
    plannedStartDate: "",
    plannedEndDate: "",
    expectedOutcome: "",
    dependencyNote: "",
  });

  const details = trpc.requirement.get.useQuery(
    { requirementId: selectedId! },
    { enabled: !!selectedId, retry: false }
  );
  const history = trpc.requirement.history.useQuery(
    { requirementId: selectedId! },
    { enabled: !!selectedId, retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery(
    { projectId: props.projectId },
    { enabled: props.projectPlanEnabled, retry: false }
  );
  const create = trpc.requirement.create.useMutation();
  const confirm = trpc.requirement.confirm.useMutation();
  const confirmAndCreateTask =
    trpc.requirement.confirmAndCreateTask.useMutation();
  const createTasks = trpc.projectPlan.createTasks.useMutation();
  const changeStatus = trpc.requirement.changeStatus.useMutation();
  const update = trpc.requirement.update.useMutation();
  const linkSource = trpc.requirement.linkSource.useMutation();

  const refresh = async () => {
    await Promise.all([
      utils.requirement.list.invalidate({ projectId: props.projectId }),
      utils.requirement.get.invalidate(),
      utils.requirement.history.invalidate(),
      utils.projectPlan.list.invalidate({ projectId: props.projectId }),
      utils.projectMemory.timeline.invalidate(),
      utils.projectMemory.progressTimeline.invalidate(),
      props.onChanged(),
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

  const items = query.data ?? [];
  const filtered = items;
  const selected = details.data;

  const confirmRequirement = async () => {
    if (!selected) return;
    const note =
      window.prompt("若尚未关联来源资料，请填写人工确认说明；已关联可留空。") ??
      "";
    await run(() =>
      confirm.mutateAsync({
        requirementId: selected.id,
        expectedVersion: selected.version,
        expectedProjectVersion: props.projectVersion,
        confirmationNote: note || null,
      })
    );
  };

  const openArrange = (target: ArrangeRequirement | undefined = selected) => {
    if (!target) return;
    setError("");
    setTaskNotice("");
    setSelectedId(target.id);
    setArrange({
      projectVersion: props.projectVersion,
      confirmationNote: "",
      requirementOwnerUserId: target.ownerUserId
        ? String(target.ownerUserId)
        : "",
      title: target.status === "proposed" ? `落实${target.title}` : "",
      description: target.customerStatement ?? "",
      phaseId: "",
      ownerUserId: "",
      priority: target.priority,
      plannedStartDate: "",
      plannedEndDate: "",
      expectedOutcome: target.businessValue ?? "",
      dependencyNote: "",
    });
    setArrangeMode(target.status === "proposed" ? "confirm" : "task");
  };
  const saveArrangedTask = async () => {
    if (!selected || selected.id !== selectedId || !arrangeMode) return;
    const task = {
      title: arrange.title,
      description: arrange.description || null,
      ownerUserId: Number(arrange.ownerUserId) || null,
      priority: arrange.priority as "high" | "medium" | "low",
      plannedStartDate: arrange.plannedStartDate || null,
      plannedEndDate: arrange.plannedEndDate || null,
      expectedOutcome: arrange.expectedOutcome || null,
      dependencyNote: arrange.dependencyNote || null,
    };
    const phaseId = Number(arrange.phaseId) || null;
    setError("");
    try {
      if (confirming) {
        await confirmAndCreateTask.mutateAsync({
          requirementId: selected.id,
          expectedVersion: selected.version,
          expectedProjectVersion: arrange.projectVersion,
          confirmationNote: arrange.confirmationNote || null,
          requirementOwnerUserId:
            Number(arrange.requirementOwnerUserId) || null,
          task: { ...task, phaseId },
        });
      } else {
        await createTasks.mutateAsync({
          projectId: props.projectId,
          expectedProjectVersion: arrange.projectVersion,
          phaseId,
          tasks: [{ ...task, requirementIds: [selected.id] }],
        });
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "保存失败，请查看任务列表后重试"
      );
      return;
    }
    setArrangeMode(null);
    setSelectedId(null);
    const assignee = props.members.find(
      member => member.userId === task.ownerUserId
    );
    setTaskNotice(
      assignee
        ? `任务已分配给${assignee.displayName || assignee.username}`
        : "任务已创建，待分配"
    );
    try {
      await Promise.all([refresh(), utils.projectPlan.myTasks.invalidate()]);
    } catch {
      setError("任务已创建，请刷新查看。");
    }
  };
  const openEdit = (target: EditRequirement) => {
    setEditForm({
      id: target.id,
      version: target.version,
      status: target.status,
      title: target.title,
      customerStatement: target.customerStatement ?? "",
      businessValue: target.businessValue ?? "",
      priority: target.priority,
      ownerUserId: target.ownerUserId ? String(target.ownerUserId) : "",
      changeReason: "",
    });
    setEditOpen(true);
  };

  return (
    <div className="space-y-5">
      <ProjectPageHeader
        title="需求台账"
        description="需求负责人管理业务责任，执行任务可以再分配给不同项目成员。"
        action={
          props.canEdit ? (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus />
              新增需求
            </Button>
          ) : undefined
        }
      />

      {taskNotice && (
        <p role="status" className="text-sm text-emerald-700">
          {taskNotice}
        </p>
      )}
      {error && !arrangeOpen && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <Card className="overflow-hidden rounded-2xl border-slate-200 shadow-sm">
        {!filtered.length ? (
          <CardContent className="py-16 text-center text-sm text-slate-500">
            {items.length
              ? "没有符合筛选条件的需求。"
              : "还没有需求。项目成员可以创建第一条需求。"}
          </CardContent>
        ) : (
          <div className="overflow-x-auto">
            <Table className="min-w-[1160px]">
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="pl-4">需求编号</TableHead>
                  <TableHead className="min-w-[280px]">需求名称</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>优先级</TableHead>
                  <TableHead>需求负责人</TableHead>
                  <TableHead>任务</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead>最近更新</TableHead>
                  <TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(item => {
                  const state = STATUS[item.status] ?? {
                    label: item.status,
                    className: "",
                  };
                  const priority = PRIORITY[item.priority] ?? {
                    label: item.priority,
                    className: "",
                  };
                  return (
                    <TableRow key={item.id}>
                      <TableCell className="pl-4 font-mono text-xs font-semibold text-purple-700">
                        {item.code}
                      </TableCell>
                      <TableCell>
                        <p className="max-w-[420px] truncate font-medium text-slate-900">
                          {item.title}
                        </p>
                        <div className="mt-1">
                          <ProjectOriginBadge
                            origin={
                              item.confirmationNote?.includes("AI候选")
                                ? "ai_confirmed"
                                : "manual"
                            }
                          />
                        </div>
                        {item.customerStatement && (
                          <p className="mt-1 max-w-[420px] truncate text-xs text-slate-400">
                            {item.customerStatement}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={state.className}>
                          {state.label}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge
                          className={`${priority.className} hover:${priority.className}`}
                        >
                          {priority.label}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {item.ownerName || (
                          <span className="text-amber-700">待分配</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span
                          className={
                            item.taskCount
                              ? "font-medium text-blue-700"
                              : "text-amber-600"
                          }
                        >
                          {item.taskCount ? `${item.taskCount}项` : "未拆分"}
                        </span>
                      </TableCell>
                      <TableCell>
                        {item.sourceCount ? (
                          `${item.sourceCount}份`
                        ) : (
                          <span className="text-slate-400">无</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-slate-500">
                        {item.updatedAt
                          ? new Date(item.updatedAt).toLocaleDateString("zh-CN")
                          : "—"}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1.5 text-xs font-semibold">
                          <button
                            className="inline-flex items-center gap-1 text-slate-700 hover:text-red-600"
                            onClick={() =>
                              props.canEdit
                                ? openEdit(item)
                                : setSelectedId(item.id)
                            }
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {props.canEdit ? "编辑需求" : "查看需求"}
                          </button>
                          {props.canManage && !item.ownerName && (
                            <button
                              className="text-amber-700 hover:text-amber-800"
                              onClick={() => openEdit(item)}
                            >
                              分配负责人
                            </button>
                          )}
                          {props.canManage &&
                            props.projectPlanEnabled &&
                            (item.status === "proposed" ||
                              canAddLinkedTask(item.status)) && (
                              <button
                                className="text-red-600 hover:text-red-700"
                                onClick={() => openArrange(item)}
                              >
                                {item.status === "proposed"
                                  ? "确认并安排任务"
                                  : "安排任务"}
                              </button>
                            )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <Sheet open={createOpen} onOpenChange={setCreateOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>新增需求草稿</SheetTitle>
            <SheetDescription>
              先记录客户真实诉求，确认后再拆分执行任务。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              需求名称
              <Input
                className="mt-1"
                value={form.title}
                onChange={event =>
                  setForm(v => ({ ...v, title: event.target.value }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              客户原始表述
              <Textarea
                className="mt-1"
                value={form.customerStatement}
                onChange={event =>
                  setForm(v => ({
                    ...v,
                    customerStatement: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              业务价值
              <Textarea
                className="mt-1"
                value={form.businessValue}
                onChange={event =>
                  setForm(v => ({ ...v, businessValue: event.target.value }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                优先级
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={form.priority}
                  onChange={event =>
                    setForm(v => ({ ...v, priority: event.target.value }))
                  }
                >
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </select>
              </label>
              <label className="text-sm font-medium">
                需求负责人
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={form.ownerUserId}
                  onChange={event =>
                    setForm(v => ({ ...v, ownerUserId: event.target.value }))
                  }
                >
                  <option value="">暂不指定</option>
                  {props.members.map(member => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName || member.username}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <Button
              className="w-full"
              disabled={!form.title.trim() || create.isPending}
              onClick={() =>
                run(
                  () =>
                    create.mutateAsync({
                      projectId: props.projectId,
                      expectedProjectVersion: props.projectVersion,
                      title: form.title,
                      customerStatement: form.customerStatement || null,
                      businessValue: form.businessValue || null,
                      priority: form.priority as "high" | "medium" | "low",
                      ownerUserId: form.ownerUserId
                        ? Number(form.ownerUserId)
                        : null,
                    }),
                  () => {
                    setCreateOpen(false);
                    setForm({
                      title: "",
                      customerStatement: "",
                      businessValue: "",
                      priority: "medium",
                      ownerUserId: "",
                    });
                  }
                )
              }
            >
              创建需求草稿
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={editOpen} onOpenChange={setEditOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>编辑需求</SheetTitle>
            <SheetDescription>
              AI确认写入和人工创建的需求都在这里继续维护。
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4 pb-8">
            <label className="block text-sm font-medium">
              需求名称
              <Input
                className="mt-1"
                value={editForm.title}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    title: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              客户原始表述
              <Textarea
                className="mt-1 min-h-24"
                value={editForm.customerStatement}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    customerStatement: event.target.value,
                  }))
                }
              />
            </label>
            <label className="block text-sm font-medium">
              业务价值
              <Textarea
                className="mt-1 min-h-24"
                value={editForm.businessValue}
                onChange={event =>
                  setEditForm(current => ({
                    ...current,
                    businessValue: event.target.value,
                  }))
                }
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">
                优先级
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={editForm.priority}
                  onChange={event =>
                    setEditForm(current => ({
                      ...current,
                      priority: event.target.value,
                    }))
                  }
                >
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </select>
              </label>
              <label className="text-sm font-medium">
                需求负责人
                <select
                  className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                  value={editForm.ownerUserId}
                  disabled={!props.canManage}
                  onChange={event =>
                    setEditForm(current => ({
                      ...current,
                      ownerUserId: event.target.value,
                    }))
                  }
                >
                  <option value="">待分配</option>
                  {props.members.map(member => (
                    <option key={member.userId} value={member.userId}>
                      {member.displayName || member.username}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {editForm.status !== "proposed" && (
              <label className="block text-sm font-medium">
                变更原因
                <Textarea
                  className="mt-1"
                  value={editForm.changeReason}
                  onChange={event =>
                    setEditForm(current => ({
                      ...current,
                      changeReason: event.target.value,
                    }))
                  }
                  placeholder="已确认需求的修改必须说明原因"
                />
              </label>
            )}
            <Button
              className="w-full"
              disabled={
                !editForm.title.trim() ||
                (editForm.status !== "proposed" &&
                  !editForm.changeReason.trim()) ||
                update.isPending
              }
              onClick={() =>
                run(
                  () =>
                    update.mutateAsync({
                      requirementId: editForm.id,
                      expectedVersion: editForm.version,
                      expectedProjectVersion: props.projectVersion,
                      title: editForm.title,
                      customerStatement:
                        editForm.customerStatement.trim() || null,
                      businessValue: editForm.businessValue.trim() || null,
                      priority: editForm.priority as "high" | "medium" | "low",
                      ownerUserId: editForm.ownerUserId
                        ? Number(editForm.ownerUserId)
                        : null,
                      changeReason: editForm.changeReason.trim() || undefined,
                    }),
                  () => setEditOpen(false)
                )
              }
            >
              保存需求
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={!!selectedId && !arrangeOpen}
        onOpenChange={open => {
          if (!open && !arrangeOpen) setSelectedId(null);
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>
                  {selected.code} {selected.title}
                </SheetTitle>
                <SheetDescription>
                  查看需求事实、来源、执行状态和不可覆盖的变更记录。
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-5 px-4 pb-8">
                <div className="flex flex-wrap gap-2">
                  <Badge
                    variant="outline"
                    className={
                      (STATUS[selected.status] ?? { className: "" }).className
                    }
                  >
                    {
                      (STATUS[selected.status] ?? { label: selected.status })
                        .label
                    }
                  </Badge>
                  <Badge
                    className={
                      (PRIORITY[selected.priority] ?? { className: "" })
                        .className
                    }
                  >
                    {
                      (
                        PRIORITY[selected.priority] ?? {
                          label: selected.priority,
                        }
                      ).label
                    }
                    优先级
                  </Badge>
                </div>
                {selected.customerStatement && (
                  <section>
                    <h4 className="text-sm font-semibold">客户原始表述</h4>
                    <p className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-700">
                      {selected.customerStatement}
                    </p>
                  </section>
                )}
                {selected.businessValue && (
                  <section>
                    <h4 className="text-sm font-semibold">业务价值</h4>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-600">
                      {selected.businessValue}
                    </p>
                  </section>
                )}
                <section>
                  <h4 className="text-sm font-semibold">来源资料</h4>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {selected.sources.length ? (
                      selected.sources.map(source => (
                        <Badge key={source.id} variant="secondary">
                          <Link2 className="mr-1 h-3 w-3" />
                          {source.title}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-sm text-slate-400">
                        尚未关联来源
                      </span>
                    )}
                  </div>
                  {props.canEdit && selected.status === "proposed" && (
                    <select
                      className="mt-3 h-9 w-full rounded-md border bg-white px-3 text-sm"
                      defaultValue=""
                      onChange={event => {
                        if (event.target.value)
                          run(() =>
                            linkSource.mutateAsync({
                              requirementId: selected.id,
                              sourceDocumentId: Number(event.target.value),
                              expectedProjectVersion: props.projectVersion,
                            })
                          );
                      }}
                    >
                      <option value="">关联来源资料…</option>
                      {(sources.data?.items ?? [])
                        .filter(
                          source =>
                            !selected.sources.some(
                              current => current.id === source.id
                            )
                        )
                        .map(source => (
                          <option key={source.id} value={source.id}>
                            {source.title}
                          </option>
                        ))}
                    </select>
                  )}
                </section>
                {props.canManage && selected.status === "proposed" && (
                  <section className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                    <h4 className="font-semibold text-blue-900">确认需求</h4>
                    <p className="mt-1 text-sm text-blue-700">
                      确认后可以仅保留需求，或在同一步指定需求负责人并创建执行任务。
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        onClick={() => confirmRequirement()}
                      >
                        <CheckCircle2 />
                        仅确认需求
                      </Button>
                      {props.projectPlanEnabled && (
                        <Button onClick={() => openArrange()}>
                          <Sparkles />
                          确认并安排任务
                        </Button>
                      )}
                    </div>
                  </section>
                )}
                {props.canManage &&
                  props.projectPlanEnabled &&
                  canAddLinkedTask(selected.status) && (
                    <Button onClick={() => openArrange(selected)}>
                      安排任务
                    </Button>
                  )}
                {props.canManage && selected.status === "confirmed" && (
                  <Button
                    onClick={() =>
                      run(() =>
                        changeStatus.mutateAsync({
                          requirementId: selected.id,
                          expectedVersion: selected.version,
                          expectedProjectVersion: props.projectVersion,
                          status: "in_progress",
                        })
                      )
                    }
                  >
                    进入实现
                  </Button>
                )}
                {props.canManage && selected.status === "in_progress" && (
                  <Button
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={() =>
                      run(() =>
                        changeStatus.mutateAsync({
                          requirementId: selected.id,
                          expectedVersion: selected.version,
                          expectedProjectVersion: props.projectVersion,
                          status: "delivered",
                        })
                      )
                    }
                  >
                    确认已交付
                  </Button>
                )}
                {props.canManage &&
                  ["proposed", "confirmed"].includes(selected.status) && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        const reason = window.prompt("请填写拒绝原因")?.trim();
                        if (reason)
                          run(() =>
                            changeStatus.mutateAsync({
                              requirementId: selected.id,
                              expectedVersion: selected.version,
                              expectedProjectVersion: props.projectVersion,
                              status: "rejected",
                              reason,
                            })
                          );
                      }}
                    >
                      拒绝需求
                    </Button>
                  )}
                {props.canEdit &&
                  !["delivered", "rejected"].includes(selected.status) && (
                    <Button variant="ghost" onClick={() => openEdit(selected)}>
                      编辑需求
                    </Button>
                  )}
                <section>
                  <h4 className="text-sm font-semibold">变更记录</h4>
                  <div className="mt-2 space-y-2">
                    {history.data?.length ? (
                      history.data.map(item => (
                        <div
                          key={item.id}
                          className="rounded-lg border border-slate-200 p-3 text-sm"
                        >
                          <p className="font-medium">
                            第 {item.revision} 次修订
                          </p>
                          <p className="mt-1 text-slate-500">
                            {item.changeReason}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">
                            {item.createdAt
                              ? new Date(item.createdAt).toLocaleString(
                                  "zh-CN",
                                  { hour12: false }
                                )
                              : ""}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-slate-400">暂无正式修订。</p>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <Sheet
        open={arrangeOpen}
        onOpenChange={open => {
          if (
            !open &&
            !createTasks.isPending &&
            !confirmAndCreateTask.isPending
          ) {
            setArrangeMode(null);
            setSelectedId(null);
            setError("");
          }
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>
              {confirming ? "确认需求并安排任务" : "安排任务"}
            </SheetTitle>
            <SheetDescription>
              {confirming
                ? "需求负责人管理范围和内容，任务执行人负责具体实施；两者可以不同。"
                : "任务会自动关联到下方需求。"}
            </SheetDescription>
          </SheetHeader>
          {selected && selected.id === selectedId && (
            <div className="space-y-4 px-4 pb-8">
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-800">
                <strong>{selected.code}</strong> {selected.title}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {confirming && (
                  <label className="text-sm font-medium">
                    需求负责人
                    <select
                      className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                      value={arrange.requirementOwnerUserId}
                      aria-label="需求负责人"
                      onChange={event =>
                        setArrange(v => ({
                          ...v,
                          requirementOwnerUserId: event.target.value,
                        }))
                      }
                    >
                      <option value="">暂不指定</option>
                      {props.members.map(member => (
                        <option key={member.userId} value={member.userId}>
                          {member.displayName || member.username}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="text-sm font-medium">
                  任务执行人
                  <select
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                    value={arrange.ownerUserId}
                    aria-label="任务执行人"
                    onChange={event =>
                      setArrange(v => ({
                        ...v,
                        ownerUserId: event.target.value,
                      }))
                    }
                  >
                    <option value="">待分配</option>
                    {props.members.map(member => (
                      <option key={member.userId} value={member.userId}>
                        {member.displayName || member.username}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {confirming && (
                <label className="block text-sm font-medium">
                  人工确认说明
                  <Textarea
                    className="mt-1"
                    value={arrange.confirmationNote}
                    onChange={event =>
                      setArrange(v => ({
                        ...v,
                        confirmationNote: event.target.value,
                      }))
                    }
                    placeholder="已关联来源资料时可留空"
                  />
                </label>
              )}
              <div className="border-t pt-4">
                <h4 className="mb-3 font-semibold text-slate-900">执行任务</h4>
                <div className="space-y-4">
                  <label className="block text-sm font-medium">
                    任务名称
                    <Input
                      className="mt-1"
                      value={arrange.title}
                      onChange={event =>
                        setArrange(v => ({ ...v, title: event.target.value }))
                      }
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    任务说明
                    <Textarea
                      className="mt-1"
                      value={arrange.description}
                      onChange={event =>
                        setArrange(v => ({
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
                        value={arrange.phaseId}
                        aria-label="所属阶段"
                        onChange={event =>
                          setArrange(v => ({
                            ...v,
                            phaseId: event.target.value,
                          }))
                        }
                      >
                        <option value="">待安排阶段</option>
                        {plan.data?.phases.map(phase => (
                          <option key={phase.id} value={phase.id}>
                            {phase.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm font-medium">
                      优先级
                      <select
                        className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                        value={arrange.priority}
                        onChange={event =>
                          setArrange(v => ({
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
                        value={arrange.plannedStartDate}
                        onChange={event =>
                          setArrange(v => ({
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
                        value={arrange.plannedEndDate}
                        onChange={event =>
                          setArrange(v => ({
                            ...v,
                            plannedEndDate: event.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>
                  <label className="block text-sm font-medium">
                    预期成果
                    <Textarea
                      className="mt-1"
                      value={arrange.expectedOutcome}
                      onChange={event =>
                        setArrange(v => ({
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
                      value={arrange.dependencyNote}
                      onChange={event =>
                        setArrange(v => ({
                          ...v,
                          dependencyNote: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              </div>
              {error && (
                <p role="alert" className="text-sm text-red-700">
                  {error}
                </p>
              )}
              <Button
                className="w-full"
                disabled={
                  !arrange.title.trim() ||
                  createTasks.isPending ||
                  confirmAndCreateTask.isPending
                }
                onClick={saveArrangedTask}
              >
                {confirming ? "确认并创建关联任务" : "创建任务"}
              </Button>
              <p className="text-xs text-slate-500">
                保存后，需求台账、项目计划、我的任务和项目进展会同步更新；任何一步失败都会整体撤销。
              </p>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
