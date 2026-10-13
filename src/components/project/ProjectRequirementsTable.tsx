import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Filter,
  Link2,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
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
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [arrangeOpen, setArrangeOpen] = useState(false);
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
  const [arrange, setArrange] = useState({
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
  const filtered = useMemo(
    () =>
      items.filter(item => {
        if (status !== "all" && item.status !== status) return false;
        const keyword = search.trim().toLowerCase();
        return (
          !keyword ||
          `${item.code} ${item.title} ${item.customerStatement ?? ""}`
            .toLowerCase()
            .includes(keyword)
        );
      }),
    [items, status, search]
  );
  const counts = useMemo(
    () => ({
      all: items.length,
      proposed: items.filter(item => item.status === "proposed").length,
      confirmed: items.filter(item => item.status === "confirmed").length,
      in_progress: items.filter(item => item.status === "in_progress").length,
      delivered: items.filter(item => item.status === "delivered").length,
    }),
    [items]
  );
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

  const openArrange = () => {
    if (!selected) return;
    setArrange({
      confirmationNote: "",
      requirementOwnerUserId: selected.ownerUserId
        ? String(selected.ownerUserId)
        : "",
      title: `落实${selected.title}`,
      description: selected.customerStatement ?? "",
      phaseId: "",
      ownerUserId: "",
      priority: selected.priority,
      plannedStartDate: "",
      plannedEndDate: "",
      expectedOutcome: selected.businessValue ?? "",
      dependencyNote: "",
    });
    setArrangeOpen(true);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-900">需求台账</h2>
          <p className="mt-1 text-sm text-slate-500">
            集中查看每条需求的当前状态、负责人、来源和执行任务。
          </p>
        </div>
        {props.canEdit && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus />
            新增需求
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          ["all", "全部", counts.all],
          ["proposed", "待确认", counts.proposed],
          ["confirmed", "已确认", counts.confirmed],
          ["in_progress", "实现中", counts.in_progress],
          ["delivered", "已交付", counts.delivered],
        ].map(([key, label, value]) => (
          <button
            key={String(key)}
            onClick={() => setStatus(String(key))}
            className={`rounded-xl border p-4 text-left transition-all ${status === key ? "border-red-300 bg-red-50 shadow-sm" : "border-slate-200 bg-white hover:border-slate-300"}`}
          >
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="pl-9"
            placeholder="搜索需求编号、标题或客户原话"
          />
        </div>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Filter className="h-4 w-4" />
          当前显示 {filtered.length} 条
        </div>
      </div>
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <Card className="overflow-hidden border-slate-200 shadow-sm">
        {!filtered.length ? (
          <CardContent className="py-16 text-center text-sm text-slate-500">
            {items.length
              ? "没有符合筛选条件的需求。"
              : "还没有需求。项目成员可以创建第一条需求。"}
          </CardContent>
        ) : (
          <Table>
            <TableHeader className="bg-slate-50">
              <TableRow>
                <TableHead className="pl-4">编号</TableHead>
                <TableHead className="min-w-[280px]">需求名称</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>优先级</TableHead>
                <TableHead>负责人</TableHead>
                <TableHead>任务</TableHead>
                <TableHead>来源</TableHead>
                <TableHead>最近更新</TableHead>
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
                  <TableRow
                    key={item.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedId(item.id)}
                  >
                    <TableCell className="pl-4 font-mono text-xs font-semibold text-purple-700">
                      {item.code}
                    </TableCell>
                    <TableCell>
                      <p className="max-w-[420px] truncate font-medium text-slate-900">
                        {item.title}
                      </p>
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
                        <span className="text-slate-400">未指定</span>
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
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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

      <Sheet
        open={!!selectedId}
        onOpenChange={open => !open && setSelectedId(null)}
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
                        <Button onClick={openArrange}>
                          <Sparkles />
                          确认并安排任务
                        </Button>
                      )}
                    </div>
                  </section>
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
                    <Button
                      variant="ghost"
                      onClick={() => {
                        const title = window
                          .prompt("修改需求名称", selected.title)
                          ?.trim();
                        if (!title) return;
                        const reason =
                          selected.status === "proposed"
                            ? undefined
                            : window.prompt("请填写本次变更原因")?.trim();
                        if (selected.status !== "proposed" && !reason) return;
                        run(() =>
                          update.mutateAsync({
                            requirementId: selected.id,
                            expectedVersion: selected.version,
                            expectedProjectVersion: props.projectVersion,
                            title,
                            changeReason: reason,
                          })
                        );
                      }}
                    >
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

      <Sheet open={arrangeOpen} onOpenChange={setArrangeOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>确认需求并安排任务</SheetTitle>
            <SheetDescription>
              需求负责人管理范围和内容，任务执行人负责具体实施；两者可以不同。
            </SheetDescription>
          </SheetHeader>
          {selected && (
            <div className="space-y-4 px-4 pb-8">
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-800">
                <strong>{selected.code}</strong> {selected.title}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm font-medium">
                  需求负责人
                  <select
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                    value={arrange.requirementOwnerUserId}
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
                <label className="text-sm font-medium">
                  执行负责人
                  <select
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3"
                    value={arrange.ownerUserId}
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
              <Button
                className="w-full"
                disabled={
                  !arrange.title.trim() || confirmAndCreateTask.isPending
                }
                onClick={() =>
                  run(
                    () =>
                      confirmAndCreateTask.mutateAsync({
                        requirementId: selected.id,
                        expectedVersion: selected.version,
                        expectedProjectVersion: props.projectVersion,
                        confirmationNote: arrange.confirmationNote || null,
                        requirementOwnerUserId: arrange.requirementOwnerUserId
                          ? Number(arrange.requirementOwnerUserId)
                          : null,
                        task: {
                          title: arrange.title,
                          description: arrange.description || null,
                          phaseId: arrange.phaseId
                            ? Number(arrange.phaseId)
                            : null,
                          ownerUserId: arrange.ownerUserId
                            ? Number(arrange.ownerUserId)
                            : null,
                          priority: arrange.priority as
                            "high" | "medium" | "low",
                          plannedStartDate: arrange.plannedStartDate || null,
                          plannedEndDate: arrange.plannedEndDate || null,
                          expectedOutcome: arrange.expectedOutcome || null,
                          dependencyNote: arrange.dependencyNote || null,
                        },
                      }),
                    () => {
                      setArrangeOpen(false);
                      setSelectedId(null);
                    }
                  )
                }
              >
                确认并创建关联任务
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
