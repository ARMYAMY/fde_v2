import { reviewHandoff } from "./reviewHandoff";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  Activity,
  Archive,
  Bot,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileText,
  Gavel,
  Link2,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  Upload,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import { SourceAiControls } from "./SourceAiControls";
import { ProjectOriginBadge, ProjectPageHeader } from "./ProjectPageChrome";

type Props = {
  projectId: number;
  projectVersion: number;
  memoryRevision?: number;
  canEdit: boolean;
  canManage: boolean;
  ownerLabel: string;
  mode: "timeline" | "facts" | "sources";
  onChanged: () => Promise<void>;
  timelineDigestEnabled?: boolean;
  focusType?: string | null;
  focusId?: number | null;
};
const statusText: Record<string, string> = {
  proposed: "草稿",
  confirmed: "已确认",
  in_progress: "进行中",
  delivered: "已交付",
  rejected: "已拒绝",
  superseded: "已替代",
  cancelled: "已取消",
};
const sourceText: Record<string, string> = {
  meeting: "会议",
  note: "手工笔记",
  email_summary: "邮件摘要",
  external_link: "外部链接",
  file: "文件",
  test_report: "测试报告",
  other: "其他",
};
const toLocalInput = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function ProjectMemoryPanel(props: Props) {
  if (props.mode === "timeline") return <Timeline {...props} />;
  if (props.mode === "facts") return <Facts {...props} />;
  return <Sources {...props} />;
}

const eventTypeText: Record<string, string> = {
  source: "会议与资料",
  requirement: "需求",
  decision: "决策",
  task: "任务",
  delivery: "交付",
  project_state: "项目变化",
  mixed: "综合进展",
};

function Timeline({
  projectId,
  projectVersion,
  canEdit,
  timelineDigestEnabled,
  onChanged,
}: Props) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("progressView") === "audit" ? "audit" : "progress";
  const setView = (next: "progress" | "audit") => {
    const params = new URLSearchParams(searchParams);
    if (next === "audit") params.set("progressView", "audit"); else params.delete("progressView");
    setSearchParams(params, { replace: true });
  };
  const visibleView = timelineDigestEnabled ? view : "audit";
  const requestedFilter = searchParams.get("progressFilter") ?? "key";
  const filter = ["key", "all", "source", "requirement", "decision", "task", "delivery", "project_state"].includes(requestedFilter) ? requestedFilter : "key";
  const setFilter = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === "key") params.delete("progressFilter"); else params.set("progressFilter", next);
    setSearchParams(params, { replace: true });
  };
  const [auditType, setAuditType] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [progressEditorOpen, setProgressEditorOpen] = useState(false);
  const [editingProgress, setEditingProgress] = useState<{
    id: number;
    version: number;
  } | null>(null);
  const [progressForm, setProgressForm] = useState({
    title: "",
    completedItems: "",
    inProgressItems: "",
    blockers: "",
    nextSteps: "",
    occurredAt: toLocalInput(),
  });
  const categories = [
    "source",
    "requirement",
    "decision",
    "task",
    "delivery",
    "project_state",
  ].includes(filter)
    ? [filter as "source" | "requirement" | "decision" | "task" | "delivery" | "project_state"]
    : undefined;
  const progress = trpc.projectMemory.progressTimeline.useQuery(
    { projectId, categories, limit: 50 },
    {
      enabled: Boolean(timelineDigestEnabled && visibleView === "progress"),
      retry: false,
    }
  );
  const timeline = trpc.projectMemory.timeline.useQuery(
    { projectId, eventTypes: auditType ? [auditType] : undefined, limit: 100 },
    { enabled: visibleView === "audit", retry: false }
  );
  const progressUpdates = trpc.projectMemory.listProgressUpdates.useQuery(
    { projectId },
    { retry: false }
  );
  const createProgress = trpc.projectMemory.createProgressUpdate.useMutation({
    onSuccess: async () => {
      setProgressEditorOpen(false);
      setProgressForm({
        title: "",
        completedItems: "",
        inProgressItems: "",
        blockers: "",
        nextSteps: "",
        occurredAt: toLocalInput(),
      });
      await Promise.all([
        utils.projectMemory.listProgressUpdates.invalidate({ projectId }),
        utils.projectMemory.progressTimeline.invalidate(),
        utils.projectMemory.timeline.invalidate(),
        onChanged(),
      ]);
    },
  });
  const updateProgress = trpc.projectMemory.updateProgressUpdate.useMutation({
    onSuccess: async () => {
      setProgressEditorOpen(false);
      setEditingProgress(null);
      await Promise.all([
        utils.projectMemory.listProgressUpdates.invalidate({ projectId }),
        utils.projectMemory.progressTimeline.invalidate(),
        utils.projectMemory.timeline.invalidate(),
        onChanged(),
      ]);
    },
  });
  const openProgressEditor = (
    item?: NonNullable<typeof progressUpdates.data>[number]
  ) => {
    if (item) {
      const occurredAt = new Date(item.occurredAt);
      occurredAt.setMinutes(
        occurredAt.getMinutes() - occurredAt.getTimezoneOffset()
      );
      setEditingProgress({ id: item.id, version: item.version });
      setProgressForm({
        title: item.title,
        completedItems: item.completedItems ?? "",
        inProgressItems: item.inProgressItems ?? "",
        blockers: item.blockers ?? "",
        nextSteps: item.nextSteps ?? "",
        occurredAt: occurredAt.toISOString().slice(0, 16),
      });
    } else {
      setEditingProgress(null);
      setProgressForm({
        title: "",
        completedItems: "",
        inProgressItems: "",
        blockers: "",
        nextSteps: "",
        occurredAt: toLocalInput(),
      });
    }
    setProgressEditorOpen(true);
  };
  const progressItems = (progress.data?.items ?? []).filter(item =>
    filter === "key" ? !item.detailOnly : true
  );
  const auditGroups = useMemo(
    () => groupByDate(timeline.data?.items ?? []),
    [timeline.data?.items]
  );
  const progressGroups = useMemo(
    () => groupByDate(progressItems),
    [progressItems]
  );
  const goTo = (type: string, id?: number) => {
    const params = new URLSearchParams();
    if (type === "source_document") params.set("tab", "sources");
    else if (["project_plan_item", "project_task", "project_phase"].includes(type)) { params.set("tab", "plan"); params.set("type", "task"); }
    else if (type === "delivery_version") params.set("tab", "delivery");
    else if (type === "decision" || type === "requirement") {
      params.set("tab", type === "decision" ? "decisions" : "requirements");
      params.set("type", type);
    } else params.set("tab", "overview");
    if (id) params.set("id", String(id));
    navigate({ search: params.toString() });
  };
  return (
    <div className="space-y-4">
      <ProjectPageHeader
        title="项目进展"
        description="把系统变化、AI确认简报和人工记录整理成可读进展；完整操作仍保留用于追溯。"
        action={
          canEdit ? (
            <Button onClick={() => openProgressEditor()}>
              <Plus />
              记录进展
            </Button>
          ) : undefined
        }
      />
      {(progressUpdates.data?.length ?? 0) > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          {progressUpdates.data?.slice(0, 4).map(item => (
            <Card key={item.id}>
              <CardContent className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium text-slate-900">{item.title}</h3>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {item.origin === "ai_confirmed"
                        ? "AI确认写入"
                        : "人工记录"}
                    </Badge>
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => openProgressEditor(item)}
                      >
                        编辑
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-3 space-y-1 text-sm text-slate-600">
                  {item.completedItems && (
                    <p>
                      <span className="font-medium text-emerald-700">
                        已完成：
                      </span>
                      {item.completedItems}
                    </p>
                  )}
                  {item.inProgressItems && (
                    <p>
                      <span className="font-medium text-blue-700">
                        进行中：
                      </span>
                      {item.inProgressItems}
                    </p>
                  )}
                  {item.blockers && (
                    <p>
                      <span className="font-medium text-red-700">阻塞：</span>
                      {item.blockers}
                    </p>
                  )}
                  {item.nextSteps && (
                    <p>
                      <span className="font-medium text-violet-700">
                        下一步：
                      </span>
                      {item.nextSteps}
                    </p>
                  )}
                </div>
                <p className="mt-3 text-xs text-slate-400">
                  {new Date(item.occurredAt).toLocaleString("zh-CN")}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <div className="inline-flex rounded-lg bg-slate-100 p-1">
        {timelineDigestEnabled && (
          <Button
            size="sm"
            variant={visibleView === "progress" ? "default" : "ghost"}
            onClick={() => setView("progress")}
          >
            项目进展
          </Button>
        )}
        <Button
          size="sm"
          variant={visibleView === "audit" ? "default" : "ghost"}
          onClick={() => setView("audit")}
        >
          完整记录
        </Button>
      </div>

      {visibleView === "progress" ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <TimelineMetric
              label="最近更新"
              value={
                progress.data?.summary.latestProgressAt
                  ? formatDate(progress.data.summary.latestProgressAt)
                  : "暂无"
              }
            />
            <TimelineMetric
              label="待确认需求"
              value={
                progress.data?.summary.pendingRequirements
                  ? `${progress.data.summary.pendingRequirements}项`
                  : "暂无"
              }
            />
            <TimelineMetric
              label="待确认决策"
              value={
                progress.data?.summary.pendingDecisions
                  ? `${progress.data.summary.pendingDecisions}项`
                  : "暂无"
              }
            />
            <TimelineMetric
              label="项目资料"
              value={
                progress.data?.summary.sourceCount
                  ? `${progress.data.summary.sourceCount}份`
                  : "暂无"
              }
            />
          </div>
          <Card>
            <CardHeader className="gap-3">
              <CardTitle>项目进展</CardTitle>
              <div className="flex flex-wrap gap-2">
                {[
                  ["key", "关键进展"],
                  ["all", "全部动态"],
                  ["source", "会议资料"],
                  ["requirement", "需求"],
                  ["decision", "决策"],
                  ["task", "任务"],
                  ["delivery", "交付"],
                  ["project_state", "项目变化"],
                ].map(([value, label]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={filter === value ? "secondary" : "ghost"}
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              {progress.isLoading ? (
                <Loader2 className="mx-auto animate-spin" />
              ) : !progressItems.length ? (
                <Empty text="还没有项目进展。添加第一份会议或项目资料后，这里会自动形成项目记录。" />
              ) : (
                <div className="space-y-7">
                  {progressGroups.map(group => (
                    <section key={group.date} className="space-y-3">
                      <h3 className="text-sm font-semibold text-slate-500">
                        {group.date}
                      </h3>
                      {group.items.map(item => {
                        const open = expanded.has(item.groupId);
                        return (
                          <article
                            key={item.groupId}
                            className={`rounded-xl border-l-4 bg-white p-4 shadow-sm ${timelineColor(item.category, item.importance)}`}
                          >
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  {timelineIcon(item.category)}
                                  <h4 className="font-semibold text-slate-900">
                                    {item.title}
                                  </h4>
                                  <Badge variant="outline">
                                    {eventTypeText[item.category] ?? "项目进展"}
                                  </Badge>
                                  <ProjectOriginBadge origin={item.origin} />
                                  {item.statusLabel && (
                                    <Badge variant="secondary">
                                      {item.statusLabel}
                                    </Badge>
                                  )}
                                </div>
                                {item.summary && (
                                  <p className="mt-2 text-sm leading-6 text-slate-600">
                                    {item.summary}
                                  </p>
                                )}
                              </div>
                              <time className="shrink-0 text-xs text-slate-400">
                                {formatTime(item.occurredAt)}
                              </time>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2 text-xs">
                              {!!item.counts.tasks && <span className="rounded-full bg-blue-50 px-2.5 py-1 text-blue-700">{item.counts.tasks}项计划与任务</span>}
                              {!!item.counts.deliveries && <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700">{item.counts.deliveries}个交付版本</span>}
                              {item.counts.requirements > 0 && (
                                <span className="rounded-full bg-purple-50 px-2.5 py-1 text-purple-700">
                                  {item.counts.requirements}项需求
                                </span>
                              )}
                              {item.counts.decisions > 0 && (
                                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">
                                  {item.counts.decisions}项决策
                                </span>
                              )}
                              {item.counts.sources > 0 && (
                                <span className="rounded-full bg-blue-50 px-2.5 py-1 text-blue-700">
                                  {item.counts.sources}份来源资料
                                </span>
                              )}
                            </div>
                            <div className="mt-4 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
                              <p className="text-xs text-slate-500">
                                操作人：{item.actor?.name ?? "系统"}
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {item.targetRefs.filter(ref => ref.parent || ["project_plan_item", "project_task", "project_phase", "delivery_version"].includes(ref.type)).filter((ref, index, refs) => refs.findIndex(other => `${other.parent?.type ?? other.type}:${other.parent?.id ?? other.id}` === `${ref.parent?.type ?? ref.type}:${ref.parent?.id ?? ref.id}`) === index).map(ref => (
                                  <Button key={`${ref.type}-${ref.id}`} size="sm" variant="outline" onClick={() => goTo(ref.parent?.type ?? ref.type, ref.parent?.id ?? ref.id)}>
                                    {(ref.parent?.type ?? ref.type) === "delivery_version" ? "查看交付版本" : "查看项目计划"}
                                  </Button>
                                ))}
                                {item.targetRefs.some(
                                  ref =>
                                    ref.type === "requirement" ||
                                    ref.type === "decision"
                                ) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      const ref = item.targetRefs.find(
                                        target =>
                                          target.type === "requirement" ||
                                          target.type === "decision"
                                      );
                                      goTo(
                                        ref?.type ?? "requirement",
                                        item.targetRefs.length === 1
                                          ? ref?.id
                                          : undefined
                                      );
                                    }}
                                  >
                                    查看需求与决策
                                  </Button>
                                )}
                                {item.sourceRefs.length > 0 && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      goTo(
                                        "source_document",
                                        item.sourceRefs.length === 1
                                          ? item.sourceRefs[0].id
                                          : undefined
                                      )
                                    }
                                  >
                                    查看来源资料
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setExpanded(current => {
                                      const next = new Set(current);
                                      if (next.has(item.groupId))
                                        next.delete(item.groupId);
                                      else next.add(item.groupId);
                                      return next;
                                    })
                                  }
                                >
                                  {open ? <ChevronUp /> : <ChevronDown />}
                                  {open
                                    ? "收起"
                                    : `展开${item.counts.details}条操作记录`}
                                </Button>
                              </div>
                            </div>
                            {open && (
                              <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
                                {item.details.slice(0, 10).map(detail => (
                                  <div
                                    key={detail.id}
                                    className="flex gap-3 text-sm"
                                  >
                                    <span className="shrink-0 text-xs text-slate-400">
                                      {formatTime(detail.occurredAt)}
                                    </span>
                                    <div>
                                      <p className="text-slate-700">
                                        {detail.title}
                                      </p>
                                      {detail.summary && (
                                        <p className="text-xs text-slate-500">
                                          {detail.summary}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                ))}
                                {item.details.length > 10 && (
                                  <button
                                    className="text-xs text-blue-600"
                                    onClick={() => setView("audit")}
                                  >
                                    还有{item.details.length - 10}
                                    条，查看全部记录
                                  </button>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </section>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>完整记录</CardTitle>
              <p className="mt-1 text-xs text-slate-500">
                用于审计和追溯，保留每一条操作。
              </p>
            </div>
            <select
              className="h-9 rounded-md border bg-white px-3 text-sm"
              value={auditType}
              onChange={e => setAuditType(e.target.value)}
            >
              <option value="">全部记录</option>
              <option value="source">会议与资料</option>
              <option value="requirement">需求</option>
              <option value="decision">决策</option>
              <option value="project_state">项目变化</option>
            </select>
          </CardHeader>
          <CardContent>
            {timeline.isLoading ? (
              <Loader2 className="mx-auto animate-spin" />
            ) : !timeline.data?.items.length ? (
              <Empty text="还没有操作记录。" />
            ) : (
              <div className="space-y-7">
                {auditGroups.map(group => (
                  <section key={group.date} className="space-y-1">
                    <h3 className="mb-2 text-sm font-semibold text-slate-500">
                      {group.date}
                    </h3>
                    {group.items.map(item => (
                      <div
                        key={item.id}
                        className="relative border-l-2 border-slate-200 py-3 pl-5"
                      >
                        <span className="absolute -left-[5px] top-5 h-2 w-2 rounded-full bg-slate-400" />
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-slate-900">
                            {item.title}
                          </p>
                          <Badge variant="outline">
                            {eventTypeText[item.eventType] ?? "项目记录"}
                          </Badge>
                        </div>
                        {item.summary && (
                          <p className="mt-1 text-sm text-slate-600">
                            {item.summary}
                          </p>
                        )}
                        <p className="mt-1 text-xs text-slate-400">
                          {formatTime(item.occurredAt)}
                        </p>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
      <Dialog open={progressEditorOpen} onOpenChange={setProgressEditorOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingProgress ? "编辑项目进展" : "记录项目进展"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="progress-title">进展标题</Label>
              <Input
                id="progress-title"
                className="mt-1"
                value={progressForm.title}
                onChange={event =>
                  setProgressForm(v => ({ ...v, title: event.target.value }))
                }
              />
            </div>
            <div>
              <Label htmlFor="progress-completed">已完成事项</Label>
              <Textarea
                id="progress-completed"
                className="mt-1"
                value={progressForm.completedItems}
                onChange={event =>
                  setProgressForm(v => ({
                    ...v,
                    completedItems: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <Label htmlFor="progress-current">进行中事项</Label>
              <Textarea
                id="progress-current"
                className="mt-1"
                value={progressForm.inProgressItems}
                onChange={event =>
                  setProgressForm(v => ({
                    ...v,
                    inProgressItems: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <Label htmlFor="progress-blockers">阻塞</Label>
              <Textarea
                id="progress-blockers"
                className="mt-1"
                value={progressForm.blockers}
                onChange={event =>
                  setProgressForm(v => ({ ...v, blockers: event.target.value }))
                }
              />
            </div>
            <div>
              <Label htmlFor="progress-next">下一步</Label>
              <Textarea
                id="progress-next"
                className="mt-1"
                value={progressForm.nextSteps}
                onChange={event =>
                  setProgressForm(v => ({
                    ...v,
                    nextSteps: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <Label htmlFor="progress-occurred">发生时间</Label>
              <Input
                id="progress-occurred"
                type="datetime-local"
                className="mt-1"
                value={progressForm.occurredAt}
                onChange={event =>
                  setProgressForm(v => ({
                    ...v,
                    occurredAt: event.target.value,
                  }))
                }
              />
            </div>
            {(createProgress.error || updateProgress.error) && (
              <p className="text-sm text-red-600">
                {createProgress.error?.message || updateProgress.error?.message}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setProgressEditorOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={
                !progressForm.title.trim() ||
                createProgress.isPending ||
                updateProgress.isPending
              }
              onClick={() => {
                const values = {
                  title: progressForm.title,
                  completedItems: progressForm.completedItems || null,
                  inProgressItems: progressForm.inProgressItems || null,
                  blockers: progressForm.blockers || null,
                  nextSteps: progressForm.nextSteps || null,
                  occurredAt: new Date(progressForm.occurredAt),
                };
                if (editingProgress)
                  updateProgress.mutate({
                    progressId: editingProgress.id,
                    expectedVersion: editingProgress.version,
                    expectedProjectVersion: projectVersion,
                    ...values,
                  });
                else
                  createProgress.mutate({
                    projectId,
                    expectedProjectVersion: projectVersion,
                    ...values,
                  });
              }}
            >
              {(createProgress.isPending || updateProgress.isPending) && (
                <Loader2 className="animate-spin" />
              )}
              保存进展
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TimelineMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}

function groupByDate<T extends { occurredAt: Date | string }>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const date = new Date(item.occurredAt).toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    groups.set(date, [...(groups.get(date) ?? []), item]);
  }
  return [...groups.entries()].map(([date, values]) => ({
    date,
    items: values,
  }));
}

function formatDate(value: Date | string) {
  return new Date(value).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
}
function formatTime(value: Date | string) {
  return new Date(value).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
function timelineColor(category: string, importance: string) {
  if (importance === "key") return "border-l-emerald-500";
  if (category === "decision") return "border-l-amber-500";
  if (category === "requirement") return "border-l-purple-500";
  if (category === "source") return "border-l-blue-500";
  return "border-l-slate-400";
}
function timelineIcon(category: string) {
  if (category === "decision")
    return <Gavel className="h-4 w-4 text-amber-600" />;
  if (category === "requirement")
    return <ListChecks className="h-4 w-4 text-purple-600" />;
  if (category === "source")
    return <FileText className="h-4 w-4 text-blue-600" />;
  return <Activity className="h-4 w-4 text-emerald-600" />;
}

function Sources({
  projectId,
  projectVersion,
  memoryRevision = 0,
  canManage,
  ownerLabel,
  canEdit,
  onChanged,
  focusId,
}: Props) {
  const utils = trpc.useUtils();
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false }
  );
  const usage = trpc.projectMemory.storageUsage.useQuery(
    { projectId },
    { retry: false }
  );
  const [kind, setKind] = useState<"text" | "link" | "file">("text");
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    title: "",
    summary: "",
    content: "",
    url: "",
    occurredAt: toLocalInput(),
    sourceType: "meeting",
  });
  useEffect(() => {
    if (!focusId) return;
    requestAnimationFrame(() =>
      document
        .getElementById(`source-${focusId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" })
    );
  }, [focusId, sources.data]);
  const [files, setFiles] = useState<File[]>([]);
  const [selectedSources, setSelectedSources] = useState<Set<number>>(
    new Set()
  );
  const [organizeRunId, setOrganizeRunId] = useState<number | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [editingSource, setEditingSource] = useState<{
    id: number;
    version: number;
    title: string;
    summary: string;
    occurredAt: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const organize = trpc.projectMemory.requestProjectOrganize.useMutation({
    onSuccess: run => {
      setOrganizeRunId(run.id);
      setSelectedSources(new Set());
    },
  });
  const organizeStatus = trpc.projectMemory.aiRunStatus.useQuery(
    { aiRunId: organizeRunId ?? 1 },
    {
      enabled: organizeRunId !== null,
      retry: false,
      refetchInterval: query =>
        ["done", "failed", "waiting_review"].includes(
          query.state.data?.run.status ?? ""
        )
          ? false
          : 2500,
    }
  );
  const refresh = async () => {
    await Promise.all([
      utils.projectMemory.listSources.invalidate({ projectId }),
      utils.projectMemory.storageUsage.invalidate({ projectId }),
      utils.projectMemory.timeline.invalidate(),
      utils.projectMemory.progressTimeline.invalidate(),
      onChanged(),
    ]);
  };
  const createText = trpc.projectMemory.createTextSource.useMutation({
    onSuccess: async () => {
      setForm(v => ({ ...v, title: "", summary: "", content: "" }));
      await refresh();
    },
  });
  const createLink = trpc.projectMemory.createLinkSource.useMutation({
    onSuccess: async () => {
      setForm(v => ({ ...v, title: "", summary: "", url: "" }));
      await refresh();
    },
  });
  const updateSource = trpc.projectMemory.updateSourceMetadata.useMutation();
  const archiveSource = trpc.projectMemory.archiveSource.useMutation();
  const submit = async () => {
    setError("");
    try {
      if (kind === "text")
        await createText.mutateAsync({
          projectId,
          title: form.title,
          summary: form.summary || null,
          contentText: form.content,
          occurredAt: new Date(form.occurredAt),
          sourceType: form.sourceType as
            "meeting" | "note" | "email_summary" | "test_report" | "other",
          expectedProjectVersion: projectVersion,
        });
      if (kind === "link")
        await createLink.mutateAsync({
          projectId,
          title: form.title,
          summary: form.summary || null,
          externalUrl: form.url,
          occurredAt: new Date(form.occurredAt),
          sourceType: "external_link",
          expectedProjectVersion: projectVersion,
        });
      if (kind === "file") {
        if (!files.length) throw new Error("请选择文件");
        setUploading(true);
        let nextVersion = projectVersion;
        let nextRevision = memoryRevision;
        const uploadedSourceIds: number[] = [];
        for (const currentFile of files) {
          const body = new FormData();
          body.append("file", currentFile);
          body.append("projectId", String(projectId));
          body.append("expectedProjectVersion", String(nextVersion));
          body.append(
            "title",
            files.length === 1 && form.title.trim()
              ? form.title
              : currentFile.name.replace(/\.[^.]+$/, "")
          );
          body.append("summary", form.summary);
          body.append("occurredAt", new Date(form.occurredAt).toISOString());
          const token = localStorage.getItem("ai_fde_token");
          const response = await fetch("/api/project-files/upload", {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body,
          });
          const result = await response.json();
          if (!response.ok)
            throw new Error(result.error || `上传${currentFile.name}失败`);
          uploadedSourceIds.push(result.item.id);
          if (!result.duplicate) {
            nextVersion = result.projectVersion;
            nextRevision = result.memoryRevision;
          }
        }
        setFiles([]);
        setForm(v => ({ ...v, title: "", summary: "" }));
        if (
          canEdit &&
          flags.data?.projectAiOrganizerAvailable &&
          uploadedSourceIds.length
        ) {
          const run = await organize.mutateAsync({
            projectId,
            sourceDocumentIds: uploadedSourceIds,
            expectedMemoryRevision: nextRevision,
          });
          setOrganizeRunId(run.id);
        }
        await refresh();
      }
      setCreateOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setUploading(false);
    }
  };
  const download = async (id: number, name: string) => {
    const token = localStorage.getItem("ai_fde_token");
    const response = await fetch(`/api/project-files/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      const result = await response.json();
      setError(result.error || "下载失败");
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };
  const busy =
    createText.isPending ||
    createLink.isPending ||
    uploading ||
    organize.isPending;
  const selectedSource =
    sources.data?.items.find(item => item.id === selectedSourceId) ?? null;
  return (
    <div className="space-y-5">
      <ProjectPageHeader
        title="会议与资料"
        description="原文件不可覆盖；替换时创建新资料版本。"
        action={
          canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setKind("file");
                  setCreateOpen(true);
                }}
              >
                <Upload />
                上传文件
              </Button>
              <Button
                onClick={() => {
                  setKind("text");
                  setCreateOpen(true);
                }}
              >
                <Plus />
                添加文本或链接
              </Button>
            </div>
          ) : undefined
        }
      />
      <div className="space-y-4">
        <Card className="border-0 bg-transparent shadow-none">
          <CardContent className="p-0">
            {!sources.data?.items.length ? (
              <Empty text="还没有项目资料。项目成员可以添加第一份会议纪要、链接或文件。" />
            ) : (
              <div className="grid gap-4 pt-5 lg:grid-cols-2">
                {sources.data.items.map(item => (
                  <div
                    id={`source-${item.id}`}
                    key={item.id}
                    className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${focusId === item.id ? "ring-2 ring-blue-400" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 gap-3">
                        {canEdit &&
                          flags.data?.projectAiOrganizerAvailable &&
                          !item.externalUrl && (
                            <input
                              type="checkbox"
                              className="mt-1 h-4 w-4"
                              checked={selectedSources.has(item.id)}
                              onChange={() =>
                                setSelectedSources(current => {
                                  const next = new Set(current);
                                  if (next.has(item.id)) next.delete(item.id);
                                  else next.add(item.id);
                                  return next;
                                })
                              }
                              aria-label={`选择${item.title}进行AI整理`}
                            />
                          )}
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-medium">{item.title}</p>
                            <Badge variant="secondary">
                              {sourceText[item.sourceType] ?? item.sourceType}
                            </Badge>
                          </div>
                          <p className="mt-1 text-sm text-slate-600">
                            {item.summary || "未填写摘要"}
                          </p>
                          <p className="mt-2 text-xs text-slate-400">
                            发生于{" "}
                            {new Date(item.occurredAt).toLocaleString("zh-CN")}
                            {item.fileSize
                              ? ` · ${(item.fileSize / 1024 / 1024).toFixed(2)}MB`
                              : ""}
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => setSelectedSourceId(item.id)}
                      >
                        <Eye className="h-4 w-4" />
                        查看详情
                      </Button>
                    </div>
                  </div>
                ))}
                {canEdit && flags.data?.projectAiOrganizerAvailable && (
                  <div className="sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-200 bg-white/95 p-3 shadow-lg backdrop-blur lg:col-span-2">
                    <div>
                      <p className="text-sm font-medium text-violet-900">
                        已选择 {selectedSources.size} 份资料
                      </p>
                      <p className="text-xs text-slate-500">
                        系统会自动解析，并对照当前项目生成增量建议。
                      </p>
                    </div>
                    <Button
                      disabled={!selectedSources.size || organize.isPending}
                      onClick={() =>
                        organize.mutate({
                          projectId,
                          sourceDocumentIds: [...selectedSources],
                          expectedMemoryRevision: memoryRevision,
                        })
                      }
                    >
                      {organize.isPending ? (
                        <Loader2 className="animate-spin" />
                      ) : (
                        <Bot />
                      )}
                      让AI整理项目
                    </Button>
                  </div>
                )}
                {organizeRunId && (
                  <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-800 lg:col-span-2">
                    {organizeStatus.data?.run.status === "done"
                      ? reviewHandoff(canManage, ownerLabel, organizeStatus.data.pendingCount)
                      : organizeStatus.data?.run.status === "waiting_review"
                        ? "部分OCR结果需要确认，确认解析后系统会自动继续。"
                        : organizeStatus.data?.run.status === "failed"
                          ? `整理失败：${organizeStatus.data.run.errorMessage ?? "请稍后重试"}`
                          : `正在整理项目：${organizeStatus.data?.progress ?? 0}% ${organizeStatus.data?.step ?? ""}`}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        <Sheet open={createOpen} onOpenChange={setCreateOpen}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>添加会议与项目资料</SheetTitle>
            </SheetHeader>
            <div className="space-y-3">
              {!canEdit ? (
                <p className="text-sm text-slate-500">
                  你可以查看摘要；原文和新增资料仅对项目成员开放。
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                    {(["text", "link", "file"] as const).map(value => (
                      <Button
                        key={value}
                        variant={kind === value ? "default" : "ghost"}
                        size="sm"
                        onClick={() => setKind(value)}
                      >
                        {value === "text"
                          ? "文本"
                          : value === "link"
                            ? "链接"
                            : "文件"}
                      </Button>
                    ))}
                  </div>
                  <Input
                    placeholder="资料标题"
                    value={form.title}
                    onChange={e =>
                      setForm(v => ({ ...v, title: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="人工摘要（建议填写）"
                    value={form.summary}
                    onChange={e =>
                      setForm(v => ({ ...v, summary: e.target.value }))
                    }
                  />
                  <label className="block text-xs text-slate-500">
                    发生时间
                    <Input
                      type="datetime-local"
                      className="mt-1"
                      value={form.occurredAt}
                      onChange={e =>
                        setForm(v => ({ ...v, occurredAt: e.target.value }))
                      }
                    />
                  </label>
                  {kind === "text" && (
                    <>
                      <select
                        className="h-10 w-full rounded-md border bg-white px-3 text-sm"
                        value={form.sourceType}
                        onChange={e =>
                          setForm(v => ({ ...v, sourceType: e.target.value }))
                        }
                      >
                        <option value="meeting">会议文本</option>
                        <option value="note">手工笔记</option>
                        <option value="email_summary">邮件摘要</option>
                        <option value="test_report">测试报告</option>
                        <option value="other">其他</option>
                      </select>
                      <Textarea
                        className="min-h-40"
                        placeholder="粘贴正文"
                        value={form.content}
                        onChange={e =>
                          setForm(v => ({ ...v, content: e.target.value }))
                        }
                      />
                    </>
                  )}
                  {kind === "link" && (
                    <Input
                      placeholder="https://..."
                      value={form.url}
                      onChange={e =>
                        setForm(v => ({ ...v, url: e.target.value }))
                      }
                    />
                  )}{" "}
                  {kind === "file" && (
                    <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-5 text-sm text-slate-500">
                      <Upload />
                      <span>
                        {files.length
                          ? `已选择 ${files.length} 个文件`
                          : "选择最多20份 PDF、Office 或图片（单份≤10MB）"}
                      </span>
                      <input
                        className="hidden"
                        type="file"
                        multiple
                        accept=".pdf,.docx,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
                        onChange={e =>
                          setFiles(
                            Array.from(e.target.files ?? []).slice(0, 20)
                          )
                        }
                      />
                    </label>
                  )}
                  {error && <p className="text-sm text-red-600">{error}</p>}
                  <Button
                    className="w-full"
                    disabled={
                      busy ||
                      (!form.title.trim() && kind !== "file") ||
                      (kind === "text" && !form.content.trim()) ||
                      (kind === "link" && !form.url.trim()) ||
                      (kind === "file" && !files.length)
                    }
                    onClick={submit}
                  >
                    {busy ? <Loader2 className="animate-spin" /> : <Plus />}
                    {kind === "file"
                      ? canEdit && flags.data?.projectAiOrganizerAvailable
                        ? "上传并让AI整理项目"
                        : "上传文件"
                      : "保存资料"}
                  </Button>
                  {kind === "file" &&
                    canEdit &&
                    flags.data?.projectAiOrganizerAvailable && (
                      <p className="text-xs text-violet-600">
                        批量上传后将自动整理。{canManage ? "请到「AI整理」核对建议并确认。" : `你可以在「AI整理」查看建议，由${ownerLabel}或管理员审核。`}
                      </p>
                    )}
                  {(organize.error || organizeStatus.error) && (
                    <p className="text-sm text-red-600">
                      {organize.error?.message || organizeStatus.error?.message}
                    </p>
                  )}
                  <p className="text-xs text-slate-400">
                    文件用量：
                    {((usage.data?.usedBytes ?? 0) / 1024 / 1024).toFixed(1)}MB
                    /
                    200MB。原文件会安全保存；启动AI整理后，系统会自动解析并生成待审核建议。
                  </p>
                </>
              )}
            </div>
          </SheetContent>
        </Sheet>
      </div>
      <Sheet
        open={selectedSource !== null}
        onOpenChange={open => !open && setSelectedSourceId(null)}
      >
        <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-xl">
          {selectedSource && (
            <>
              <SheetHeader className="border-b px-6 py-5 text-left">
                <div className="flex items-center gap-2 pr-10">
                  <Badge variant="secondary">
                    {sourceText[selectedSource.sourceType] ??
                      selectedSource.sourceType}
                  </Badge>
                  <span className="text-xs text-slate-400">
                    {new Date(selectedSource.occurredAt).toLocaleString(
                      "zh-CN"
                    )}
                  </span>
                </div>
                <SheetTitle className="pr-10 text-xl">
                  {selectedSource.title}
                </SheetTitle>
                <SheetDescription className="leading-6">
                  {selectedSource.summary || "尚未填写资料摘要。"}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-5 px-6 py-5">
                {sources.data?.canReadRaw && selectedSource.contentText && (
                  <section>
                    <h3 className="mb-2 text-sm font-semibold text-slate-900">
                      资料正文
                    </h3>
                    <pre className="max-h-[42vh] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-700">
                      {selectedSource.contentText}
                    </pre>
                  </section>
                )}
                {sources.data?.canReadRaw && selectedSource.externalUrl && (
                  <a
                    className="inline-flex items-center gap-2 text-sm font-medium text-blue-600"
                    href={selectedSource.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Link2 className="h-4 w-4" />
                    打开外部资料
                  </a>
                )}
                <SourceAiControls
                  projectId={projectId}
                  sourceDocumentId={selectedSource.id}
                  canView={sources.data?.canReadRaw === true}
                  canManage={canEdit}
                  parseEnabled={
                    flags.data?.projectDocumentParseAvailable === true
                  }
                  aiEnabled={flags.data?.projectMemoryAiAvailable === true}
                />
                <div className="flex flex-wrap justify-end gap-2 border-t pt-5">
                  {sources.data?.canReadRaw && selectedSource.storageKey && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        download(
                          selectedSource.id,
                          selectedSource.originalFileName ||
                            selectedSource.title
                        )
                      }
                    >
                      <Download className="h-4 w-4" />
                      下载原文件
                    </Button>
                  )}
                  {canEdit && (
                    <>
                      <Button
                        variant="outline"
                        onClick={() => {
                          const occurredAt = new Date(
                            selectedSource.occurredAt
                          );
                          occurredAt.setMinutes(
                            occurredAt.getMinutes() -
                              occurredAt.getTimezoneOffset()
                          );
                          setSelectedSourceId(null);
                          setEditingSource({
                            id: selectedSource.id,
                            version: selectedSource.version,
                            title: selectedSource.title,
                            summary: selectedSource.summary ?? "",
                            occurredAt: occurredAt.toISOString().slice(0, 16),
                          });
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                        编辑资料信息
                      </Button>
                      <Button
                        variant="outline"
                        className="text-slate-600 hover:text-red-600"
                        onClick={async () => {
                          if (
                            !window.confirm(
                              `确认归档《${selectedSource.title}》？归档后不再出现在当前资料列表，原文和审计记录仍会保留。`
                            )
                          )
                            return;
                          setError("");
                          try {
                            await archiveSource.mutateAsync({
                              sourceDocumentId: selectedSource.id,
                              expectedVersion: selectedSource.version,
                              expectedProjectVersion: projectVersion,
                            });
                            setSelectedSourceId(null);
                            await refresh();
                          } catch (e) {
                            setError(
                              e instanceof Error ? e.message : "归档失败"
                            );
                          }
                        }}
                      >
                        <Archive className="h-4 w-4" />
                        归档资料
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
      <Sheet
        open={editingSource !== null}
        onOpenChange={open => !open && setEditingSource(null)}
      >
        <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-xl">
          <SheetHeader className="border-b px-6 py-5 text-left">
            <SheetTitle>编辑资料信息</SheetTitle>
            <SheetDescription>
              修改标题、摘要和发生时间，不会覆盖原始文件。
            </SheetDescription>
          </SheetHeader>
          {editingSource && (
            <div className="space-y-4 px-6 py-5">
              <label className="block text-sm font-medium">
                资料标题
                <Input
                  className="mt-1"
                  value={editingSource.title}
                  onChange={event =>
                    setEditingSource(current =>
                      current
                        ? { ...current, title: event.target.value }
                        : current
                    )
                  }
                />
              </label>
              <label className="block text-sm font-medium">
                人工摘要
                <Textarea
                  className="mt-1 min-h-28"
                  value={editingSource.summary}
                  onChange={event =>
                    setEditingSource(current =>
                      current
                        ? { ...current, summary: event.target.value }
                        : current
                    )
                  }
                />
              </label>
              <label className="block text-sm font-medium">
                发生时间
                <Input
                  type="datetime-local"
                  className="mt-1"
                  value={editingSource.occurredAt}
                  onChange={event =>
                    setEditingSource(current =>
                      current
                        ? { ...current, occurredAt: event.target.value }
                        : current
                    )
                  }
                />
              </label>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setEditingSource(null)}
                >
                  取消
                </Button>
                <Button
                  disabled={
                    !editingSource.title.trim() || updateSource.isPending
                  }
                  onClick={async () => {
                    setError("");
                    try {
                      await updateSource.mutateAsync({
                        sourceDocumentId: editingSource.id,
                        expectedVersion: editingSource.version,
                        expectedProjectVersion: projectVersion,
                        title: editingSource.title,
                        summary: editingSource.summary || null,
                        occurredAt: new Date(editingSource.occurredAt),
                      });
                      setEditingSource(null);
                      await refresh();
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "保存失败");
                    }
                  }}
                >
                  {updateSource.isPending && (
                    <Loader2 className="animate-spin" />
                  )}
                  保存资料信息
                </Button>
              </DialogFooter>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Facts({
  projectId,
  projectVersion,
  canEdit,
  canManage,
  onChanged,
  focusType,
  focusId,
}: Props) {
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<"requirements" | "decisions">(
    focusType === "decision" ? "decisions" : "requirements"
  );
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { retry: false }
  );
  const decisions = trpc.decision.list.useQuery(
    { projectId },
    { retry: false }
  );
  const sources = trpc.projectMemory.listSources.useQuery(
    { projectId, includeArchived: false },
    { retry: false }
  );
  const [req, setReq] = useState({
    title: "",
    customerStatement: "",
    businessValue: "",
    priority: "medium",
  });
  const [dec, setDec] = useState({
    title: "",
    background: "",
    problem: "",
    finalChoice: "",
    rationale: "",
  });
  const [createDecisionOpen, setCreateDecisionOpen] = useState(false);
  const [editingDecision, setEditingDecision] = useState<{
    id: number;
    version: number;
    status: string;
    title: string;
    background: string;
    problem: string;
    finalChoice: string;
    rationale: string;
  } | null>(null);
  const [error, setError] = useState("");
  const refresh = async () => {
    await Promise.all([
      utils.requirement.list.invalidate({ projectId }),
      utils.decision.list.invalidate({ projectId }),
      utils.projectMemory.timeline.invalidate(),
      utils.projectMemory.progressTimeline.invalidate(),
      onChanged(),
    ]);
  };
  const createReq = trpc.requirement.create.useMutation({
    onSuccess: async () => {
      setReq({
        title: "",
        customerStatement: "",
        businessValue: "",
        priority: "medium",
      });
      await refresh();
    },
  });
  const confirmReq = trpc.requirement.confirm.useMutation({
    onSuccess: refresh,
  });
  const statusReq = trpc.requirement.changeStatus.useMutation({
    onSuccess: refresh,
  });
  const updateReq = trpc.requirement.update.useMutation({ onSuccess: refresh });
  const linkReq = trpc.requirement.linkSource.useMutation({
    onSuccess: refresh,
  });
  const createDec = trpc.decision.create.useMutation({
    onSuccess: async () => {
      setDec({
        title: "",
        background: "",
        problem: "",
        finalChoice: "",
        rationale: "",
      });
      setCreateDecisionOpen(false);
      await refresh();
    },
  });
  const confirmDec = trpc.decision.confirm.useMutation({ onSuccess: refresh });
  const cancelDec = trpc.decision.cancel.useMutation({ onSuccess: refresh });
  const updateDec = trpc.decision.update.useMutation({ onSuccess: refresh });
  const linkDec = trpc.decision.linkSource.useMutation({ onSuccess: refresh });
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    }
  };
  const sourceOptions = useMemo(
    () => sources.data?.items ?? [],
    [sources.data]
  );
  const visibleTab =
    focusType === "decision"
      ? "decisions"
      : focusType === "requirement"
        ? "requirements"
        : tab;
  useEffect(() => {
    if (!focusId) return;
    requestAnimationFrame(() =>
      document
        .getElementById(`${focusType}-${focusId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" })
    );
  }, [focusType, focusId, requirements.data, decisions.data]);
  const liveEditingDecision = editingDecision
    ? decisions.data?.find(item => item.id === editingDecision.id)
    : null;
  return (
    <div className="space-y-4">
      {focusType === "decision" && (
        <ProjectPageHeader
          title="决策"
          description="已确认决策不直接覆盖；需要变化时创建修订或替代决策。"
          action={
            canEdit ? (
              <Button onClick={() => setCreateDecisionOpen(true)}>
                <Plus />
                新增决策
              </Button>
            ) : undefined
          }
        />
      )}
      {focusType !== "decision" && (
        <div className="inline-flex rounded-lg bg-slate-100 p-1">
          <Button
            size="sm"
            variant={visibleTab === "requirements" ? "default" : "ghost"}
            onClick={() => setTab("requirements")}
          >
            需求
          </Button>
          <Button
            size="sm"
            variant={visibleTab === "decisions" ? "default" : "ghost"}
            onClick={() => setTab("decisions")}
          >
            决策
          </Button>
        </div>
      )}
      {error && (
        <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {visibleTab === "requirements" ? (
        <div className="space-y-4">
          <Card className="border-0 bg-transparent shadow-none">
            <CardHeader className="hidden">
              <CardTitle>正式需求与草稿</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {!requirements.data?.length ? (
                <Empty text="还没有需求。项目成员可以创建第一条需求草稿。" />
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {requirements.data.map(item => (
                    <div
                      id={`requirement-${item.id}`}
                      key={item.id}
                      className={`rounded-lg border p-4 ${focusType === "requirement" && focusId === item.id ? "ring-2 ring-purple-400" : ""}`}
                    >
                      <div className="flex items-center gap-2">
                        <strong>
                          {item.code} · {item.title}
                        </strong>
                        <Badge variant="outline">
                          {statusText[item.status] ?? item.status}
                        </Badge>
                        <Badge variant="secondary">{item.priority}</Badge>
                      </div>
                      {item.customerStatement && (
                        <p className="mt-2 text-sm text-slate-600">
                          客户原话：{item.customerStatement}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {canEdit &&
                          item.status === "proposed" &&
                          sourceOptions.length > 0 && (
                            <select
                              className="h-8 rounded border px-2 text-xs"
                              defaultValue=""
                              onChange={e => {
                                if (e.target.value)
                                  run(() =>
                                    linkReq.mutateAsync({
                                      requirementId: item.id,
                                      sourceDocumentId: Number(e.target.value),
                                      expectedProjectVersion: projectVersion,
                                    })
                                  );
                              }}
                            >
                              <option value="">关联来源资料…</option>
                              {sourceOptions.map(s => (
                                <option key={s.id} value={s.id}>
                                  {s.title}
                                </option>
                              ))}
                            </select>
                          )}
                        {canManage && item.status === "proposed" && (
                          <Button
                            size="sm"
                            onClick={() => {
                              const note =
                                window.prompt(
                                  "若尚未关联来源资料，请填写人工确认说明；已关联可留空。"
                                ) ?? "";
                              run(() =>
                                confirmReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  confirmationNote: note || null,
                                })
                              );
                            }}
                          >
                            确认需求
                          </Button>
                        )}
                        {canManage && item.status === "confirmed" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              run(() =>
                                statusReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "in_progress",
                                })
                              )
                            }
                          >
                            开始处理
                          </Button>
                        )}
                        {canManage && item.status === "in_progress" && (
                          <Button
                            size="sm"
                            onClick={() =>
                              run(() =>
                                statusReq.mutateAsync({
                                  requirementId: item.id,
                                  expectedVersion: item.version,
                                  expectedProjectVersion: projectVersion,
                                  status: "delivered",
                                })
                              )
                            }
                          >
                            标记已交付
                          </Button>
                        )}
                        {((canEdit && item.status === "proposed") ||
                          (canManage && item.status !== "proposed")) &&
                          !["delivered", "rejected"].includes(item.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const title = window.prompt(
                                  "修改需求标题",
                                  item.title
                                );
                                if (!title?.trim()) return;
                                const reason =
                                  item.status === "proposed"
                                    ? undefined
                                    : window.prompt("请填写本次需求变更原因") ||
                                      undefined;
                                if (item.status !== "proposed" && !reason)
                                  return;
                                run(() =>
                                  updateReq.mutateAsync({
                                    requirementId: item.id,
                                    expectedVersion: item.version,
                                    expectedProjectVersion: projectVersion,
                                    title,
                                    changeReason: reason,
                                  })
                                );
                              }}
                            >
                              编辑
                            </Button>
                          )}
                        {canManage &&
                          ["proposed", "confirmed"].includes(item.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const reason = window.prompt("请填写拒绝原因");
                                if (reason)
                                  run(() =>
                                    statusReq.mutateAsync({
                                      requirementId: item.id,
                                      expectedVersion: item.version,
                                      expectedProjectVersion: projectVersion,
                                      status: "rejected",
                                      reason,
                                    })
                                  );
                              }}
                            >
                              拒绝
                            </Button>
                          )}
                      </div>
                      <RequirementDetails requirementId={item.id} />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>创建需求草稿</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {!canEdit ? (
                <p className="text-sm text-slate-500">
                  仅项目成员可以创建草稿。
                </p>
              ) : (
                <>
                  <Input
                    placeholder="需求标题"
                    value={req.title}
                    onChange={e =>
                      setReq(v => ({ ...v, title: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="客户原始表述"
                    value={req.customerStatement}
                    onChange={e =>
                      setReq(v => ({ ...v, customerStatement: e.target.value }))
                    }
                  />
                  <Textarea
                    placeholder="业务价值"
                    value={req.businessValue}
                    onChange={e =>
                      setReq(v => ({ ...v, businessValue: e.target.value }))
                    }
                  />
                  <select
                    className="h-10 w-full rounded-md border bg-white px-3"
                    value={req.priority}
                    onChange={e =>
                      setReq(v => ({ ...v, priority: e.target.value }))
                    }
                  >
                    <option value="high">高优先级</option>
                    <option value="medium">中优先级</option>
                    <option value="low">低优先级</option>
                  </select>
                  <Button
                    className="w-full"
                    disabled={!req.title.trim() || createReq.isPending}
                    onClick={() =>
                      run(() =>
                        createReq.mutateAsync({
                          projectId,
                          expectedProjectVersion: projectVersion,
                          title: req.title,
                          customerStatement: req.customerStatement || null,
                          businessValue: req.businessValue || null,
                          priority: req.priority as "high" | "medium" | "low",
                          ownerUserId: null,
                        })
                      )
                    }
                  >
                    <Plus />
                    创建草稿
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-4">
          <Card className="border-0 bg-transparent shadow-none">
            <CardHeader className="hidden">
              <CardTitle>决策记录</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {!decisions.data?.length ? (
                <Empty text="还没有决策。记录候选方案和选择依据，才能保留“为什么”。" />
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {decisions.data.map(item => (
                    <div
                      id={`decision-${item.id}`}
                      key={item.id}
                      className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${focusType === "decision" && focusId === item.id ? "ring-2 ring-amber-400" : ""}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-slate-400">
                              {item.code}
                            </span>
                            <Badge variant="outline">
                              {statusText[item.status] ?? item.status}
                            </Badge>
                          </div>
                          <strong className="mt-2 block">{item.title}</strong>
                        </div>
                        <ProjectOriginBadge
                          origin={
                            item.confirmationNote?.includes("AI候选")
                              ? "ai_confirmed"
                              : "manual"
                          }
                        />
                      </div>
                      {item.finalChoice && (
                        <p className="mt-3 text-sm leading-6 text-slate-700">
                          {item.finalChoice}
                        </p>
                      )}
                      {item.rationale && (
                        <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-500">
                          <strong>依据：</strong>
                          {item.rationale}
                        </div>
                      )}
                      <DecisionCardMeta decisionId={item.id} />
                      {item.supersededByDecisionId && (
                        <p className="mt-3 rounded bg-amber-50 p-2 text-xs text-amber-700">
                          已被{" "}
                          {decisions.data.find(
                            candidate =>
                              candidate.id === item.supersededByDecisionId
                          )?.code ??
                            `决策 #${item.supersededByDecisionId}`}{" "}
                          替代；原记录继续保留。
                        </p>
                      )}
                      {canEdit && item.status === "proposed" && (
                        <Button
                          className="mt-4"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setEditingDecision({
                              id: item.id,
                              version: item.version,
                              status: item.status,
                              title: item.title,
                              background: item.background ?? "",
                              problem: item.problem ?? "",
                              finalChoice: item.finalChoice ?? "",
                              rationale: item.rationale ?? "",
                            })
                          }
                        >
                          <Pencil className="h-4 w-4" />
                          编辑草稿
                        </Button>
                      )}
                      {canEdit && item.status === "confirmed" && (
                        <Button
                          className="mt-4"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setDec({
                              title: `${item.title}（修订）`,
                              background: item.background ?? "",
                              problem: item.problem ?? "",
                              finalChoice: item.finalChoice ?? "",
                              rationale: item.rationale ?? "",
                            });
                            setCreateDecisionOpen(true);
                          }}
                        >
                          创建修订
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Sheet open={createDecisionOpen} onOpenChange={setCreateDecisionOpen}>
            <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-xl">
              <SheetHeader className="border-b px-6 py-5 text-left">
                <SheetTitle>新增决策</SheetTitle>
                <SheetDescription>
                  候选方案和未采用原因会一起保留。
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4 px-6 py-5">
                {!canEdit ? (
                  <p className="text-sm text-slate-500">
                    仅项目成员可以创建草稿。
                  </p>
                ) : (
                  <>
                    <DecisionTextField
                      label="决策名称"
                      value={dec.title}
                      onChange={value => setDec(v => ({ ...v, title: value }))}
                    />
                    <DecisionTextField
                      label="要解决的问题"
                      multiline
                      value={dec.problem}
                      onChange={value =>
                        setDec(v => ({ ...v, problem: value }))
                      }
                    />
                    <DecisionTextField
                      label="背景"
                      multiline
                      value={dec.background}
                      onChange={value =>
                        setDec(v => ({ ...v, background: value }))
                      }
                    />
                    <DecisionTextField
                      label="最终方案"
                      multiline
                      value={dec.finalChoice}
                      onChange={value =>
                        setDec(v => ({ ...v, finalChoice: value }))
                      }
                    />
                    <DecisionTextField
                      label="决策依据"
                      multiline
                      value={dec.rationale}
                      onChange={value =>
                        setDec(v => ({ ...v, rationale: value }))
                      }
                    />
                    <div className="rounded-xl border border-dashed border-slate-200 p-4">
                      <p className="font-medium text-slate-800">候选方案</p>
                      <p className="mt-1 text-xs leading-5 text-slate-500">
                        先保存草稿，页面会自动进入编辑状态，再补充各方案的优点、缺点、成本、风险和未采用原因。
                      </p>
                    </div>
                    <div className="flex justify-end gap-2 border-t pt-5">
                      <Button
                        variant="outline"
                        onClick={() => setCreateDecisionOpen(false)}
                      >
                        取消
                      </Button>
                      <Button
                        disabled={!dec.title.trim() || createDec.isPending}
                        onClick={() =>
                          run(() =>
                            createDec.mutateAsync({
                              projectId,
                              expectedProjectVersion: projectVersion,
                              title: dec.title,
                              background: dec.background || null,
                              problem: dec.problem || null,
                              finalChoice: dec.finalChoice || null,
                              rationale: dec.rationale || null,
                            })
                          )
                        }
                      >
                        <Plus />
                        保存决策草稿
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      )}
      <Sheet
        open={editingDecision !== null}
        onOpenChange={open => !open && setEditingDecision(null)}
      >
        <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-xl">
          <SheetHeader className="border-b px-6 py-5 text-left">
            <SheetTitle>编辑决策草稿</SheetTitle>
            <SheetDescription>
              统一维护决策内容、来源证据和候选方案。
            </SheetDescription>
          </SheetHeader>
          {editingDecision && (
            <div className="space-y-4 px-6 py-5">
              <DecisionTextField
                label="决策名称"
                value={editingDecision.title}
                onChange={value =>
                  setEditingDecision(current =>
                    current ? { ...current, title: value } : current
                  )
                }
              />
              <DecisionTextField
                label="要解决的问题"
                multiline
                value={editingDecision.problem}
                onChange={value =>
                  setEditingDecision(current =>
                    current ? { ...current, problem: value } : current
                  )
                }
              />
              <DecisionTextField
                label="背景"
                multiline
                value={editingDecision.background}
                onChange={value =>
                  setEditingDecision(current =>
                    current ? { ...current, background: value } : current
                  )
                }
              />
              <DecisionTextField
                label="最终方案"
                multiline
                value={editingDecision.finalChoice}
                onChange={value =>
                  setEditingDecision(current =>
                    current ? { ...current, finalChoice: value } : current
                  )
                }
              />
              <DecisionTextField
                label="决策依据"
                multiline
                value={editingDecision.rationale}
                onChange={value =>
                  setEditingDecision(current =>
                    current ? { ...current, rationale: value } : current
                  )
                }
              />
              {sourceOptions.length > 0 && (
                <label className="block text-sm font-medium">
                  关联来源资料
                  <select
                    className="mt-1 h-10 w-full rounded-md border bg-white px-3 text-sm"
                    defaultValue=""
                    onChange={event => {
                      if (!event.target.value) return;
                      run(() =>
                        linkDec.mutateAsync({
                          decisionId: editingDecision.id,
                          sourceDocumentId: Number(event.target.value),
                          expectedProjectVersion: projectVersion,
                        })
                      );
                      event.target.value = "";
                    }}
                  >
                    <option value="">选择需要关联的资料…</option>
                    {sourceOptions.map(source => (
                      <option key={source.id} value={source.id}>
                        {source.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <DecisionDetails
                decisionId={editingDecision.id}
                decisionVersion={editingDecision.version}
                projectVersion={projectVersion}
                canEdit={canEdit}
                onChanged={refresh}
                run={run}
                embedded
              />
              <div className="flex flex-wrap justify-end gap-2 border-t pt-5">
                {canManage && (
                  <Button
                    variant="outline"
                    className="mr-auto text-slate-600 hover:text-red-600"
                    onClick={() => {
                      const reason = window.prompt("请填写取消原因");
                      if (!reason) return;
                      run(async () => {
                        await cancelDec.mutateAsync({
                          decisionId: editingDecision.id,
                          expectedVersion:
                            liveEditingDecision?.version ??
                            editingDecision.version,
                          expectedProjectVersion: projectVersion,
                          reason,
                        });
                        setEditingDecision(null);
                      });
                    }}
                  >
                    取消该决策
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => setEditingDecision(null)}
                >
                  取消
                </Button>
                <Button
                  disabled={
                    !editingDecision.title.trim() || updateDec.isPending
                  }
                  onClick={() =>
                    run(async () => {
                      await updateDec.mutateAsync({
                        decisionId: editingDecision.id,
                        expectedVersion:
                          liveEditingDecision?.version ??
                          editingDecision.version,
                        expectedProjectVersion: projectVersion,
                        title: editingDecision.title,
                        background: editingDecision.background || null,
                        problem: editingDecision.problem || null,
                        finalChoice: editingDecision.finalChoice || null,
                        rationale: editingDecision.rationale || null,
                      });
                      setEditingDecision(null);
                    })
                  }
                >
                  {updateDec.isPending && <Loader2 className="animate-spin" />}
                  保存决策
                </Button>
                {canManage && (
                  <Button
                    disabled={
                      !editingDecision.finalChoice.trim() ||
                      !editingDecision.rationale.trim() ||
                      confirmDec.isPending
                    }
                    onClick={() => {
                      const note =
                        window.prompt(
                          "若尚未关联来源资料，请填写人工确认说明；已关联可留空。"
                        ) ?? "";
                      run(async () => {
                        await updateDec.mutateAsync({
                          decisionId: editingDecision.id,
                          expectedVersion:
                            liveEditingDecision?.version ??
                            editingDecision.version,
                          expectedProjectVersion: projectVersion,
                          title: editingDecision.title,
                          background: editingDecision.background || null,
                          problem: editingDecision.problem || null,
                          finalChoice: editingDecision.finalChoice || null,
                          rationale: editingDecision.rationale || null,
                        });
                        await refresh();
                        await confirmDec.mutateAsync({
                          decisionId: editingDecision.id,
                          expectedVersion:
                            (liveEditingDecision?.version ??
                              editingDecision.version) + 1,
                          expectedProjectVersion: projectVersion + 1,
                          confirmationNote: note || null,
                        });
                        setEditingDecision(null);
                      });
                    }}
                  >
                    确认决策
                  </Button>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function RequirementDetails({ requirementId }: { requirementId: number }) {
  const [open, setOpen] = useState(false);
  const detail = trpc.requirement.get.useQuery(
    { requirementId },
    { enabled: open, retry: false }
  );
  const history = trpc.requirement.history.useQuery(
    { requirementId },
    { enabled: open, retry: false }
  );
  return (
    <div className="mt-3 border-t pt-2">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setOpen(value => !value)}
      >
        {open ? "收起证据与修订" : "查看证据与修订"}
      </Button>
      {open && (
        <div className="mt-2 space-y-2 text-xs text-slate-600">
          <p>
            来源资料：
            {detail.data?.sources.length
              ? detail.data.sources.map(source => source.title).join("、")
              : "未关联（可能使用人工确认说明）"}
          </p>
          {history.data?.length ? (
            <div className="rounded bg-slate-50 p-3">
              <p className="font-medium text-slate-700">修订历史</p>
              {history.data.map(revision => (
                <p key={revision.id} className="mt-1">
                  第{revision.revision}版：{revision.changeReason} ·{" "}
                  {new Date(revision.createdAt ?? 0).toLocaleString("zh-CN")}
                </p>
              ))}
            </div>
          ) : (
            <p>暂无正式需求修订。</p>
          )}
        </div>
      )}
    </div>
  );
}

function DecisionTextField({
  label,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      {multiline ? (
        <Textarea
          className="mt-1 min-h-24"
          value={value}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <Input
          className="mt-1"
          value={value}
          onChange={event => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

function DecisionCardMeta({ decisionId }: { decisionId: number }) {
  const detail = trpc.decision.get.useQuery({ decisionId }, { retry: false });
  const sourceNames = detail.data?.sources.map(source => source.title) ?? [];
  return (
    <p className="mt-3 text-xs leading-5 text-slate-400">
      {detail.data?.options.length ?? 0}个候选方案 · 来源：
      {sourceNames.length ? sourceNames.join("、") : "人工录入"}
    </p>
  );
}

function DecisionDetails({
  decisionId,
  decisionVersion,
  projectVersion,
  canEdit,
  onChanged,
  run,
  embedded = false,
}: {
  decisionId: number;
  decisionVersion: number;
  projectVersion: number;
  canEdit: boolean;
  onChanged: () => Promise<void>;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  embedded?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [optionDraft, setOptionDraft] = useState<{
    id: number | null;
    version: number;
    title: string;
    pros: string;
    cons: string;
    cost: string;
    risk: string;
    selected: boolean;
    rejectionReason: string;
  } | null>(null);
  const utils = trpc.useUtils();
  const detail = trpc.decision.get.useQuery(
    { decisionId },
    { enabled: embedded || open, retry: false }
  );
  const addOption = trpc.decision.addOption.useMutation({
    onSuccess: async () => {
      await utils.decision.get.invalidate({ decisionId });
      await onChanged();
    },
  });
  const updateOption = trpc.decision.updateOption.useMutation({
    onSuccess: async () => {
      await utils.decision.get.invalidate({ decisionId });
      await onChanged();
    },
  });
  const removeOption = trpc.decision.removeDraftOption.useMutation({
    onSuccess: async () => {
      await utils.decision.get.invalidate({ decisionId });
      await onChanged();
    },
  });
  const blankOption = () => ({
    id: null,
    version: 0,
    title: "",
    pros: "",
    cons: "",
    cost: "",
    risk: "",
    selected: false,
    rejectionReason: "",
  });
  const currentDecisionVersion = detail.data?.version ?? decisionVersion;
  const detailContent = (
    <div className="space-y-3 text-xs text-slate-600">
      <p>
        来源资料：
        {detail.data?.sources.length
          ? detail.data.sources.map(source => source.title).join("、")
          : "未关联（确认前需补充资料或人工确认说明）"}
      </p>
      <div className="flex items-center justify-between gap-3">
        <p className="font-semibold text-slate-800">候选方案</p>
        {canEdit && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setOptionDraft(blankOption())}
          >
            <Plus className="h-4 w-4" />
            添加候选方案
          </Button>
        )}
      </div>
      {detail.data?.options.length ? (
        <div className="grid gap-2">
          {detail.data.options.map(option => (
            <div key={option.id} className="rounded-xl bg-slate-50 p-3">
              <p className="font-medium text-slate-800">
                {option.title}
                {option.selected === 1 ? "（采用）" : ""}
              </p>
              {option.pros && <p className="mt-1">优点：{option.pros}</p>}
              {option.cons && <p>缺点：{option.cons}</p>}
              {option.cost && <p>成本：{option.cost}</p>}
              {option.risk && <p>风险：{option.risk}</p>}
              {option.rejectionReason && (
                <p>未采用原因：{option.rejectionReason}</p>
              )}
              {canEdit && (
                <div className="mt-3 flex gap-2 border-t pt-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setOptionDraft({
                        id: option.id,
                        version: option.version,
                        title: option.title,
                        pros: option.pros ?? "",
                        cons: option.cons ?? "",
                        cost: option.cost ?? "",
                        risk: option.risk ?? "",
                        selected: option.selected === 1,
                        rejectionReason: option.rejectionReason ?? "",
                      })
                    }
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-600"
                    disabled={removeOption.isPending}
                    onClick={() => {
                      if (!window.confirm("确认删除这个草稿候选方案？")) return;
                      run(() =>
                        removeOption.mutateAsync({
                          optionId: option.id,
                          expectedDecisionVersion: currentDecisionVersion,
                          expectedProjectVersion: projectVersion,
                        })
                      );
                    }}
                  >
                    删除
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-xl border border-dashed p-4 text-slate-500">
          尚未记录候选方案。
        </p>
      )}
    </div>
  );
  return (
    <div className={embedded ? "border-t pt-5" : "mt-3 border-t pt-2"}>
      {embedded ? (
        detailContent
      ) : (
        <>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpen(value => !value)}
          >
            {open ? "收起方案与证据" : "查看候选方案与证据"}
          </Button>
          {open && <div className="mt-2">{detailContent}</div>}
        </>
      )}
      <Dialog
        open={optionDraft !== null}
        onOpenChange={value => !value && setOptionDraft(null)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {optionDraft?.id ? "编辑候选方案" : "添加候选方案"}
            </DialogTitle>
          </DialogHeader>
          {optionDraft && (
            <div className="space-y-4">
              <label className="block text-sm font-medium">
                方案名称
                <Input
                  className="mt-1"
                  value={optionDraft.title}
                  onChange={event =>
                    setOptionDraft(current =>
                      current
                        ? { ...current, title: event.target.value }
                        : current
                    )
                  }
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                {[
                  ["pros", "优点"],
                  ["cons", "缺点"],
                  ["cost", "成本"],
                  ["risk", "风险"],
                ].map(([key, label]) => (
                  <label key={key} className="block text-sm font-medium">
                    {label}
                    <Textarea
                      className="mt-1"
                      value={
                        optionDraft[key as "pros" | "cons" | "cost" | "risk"]
                      }
                      onChange={event =>
                        setOptionDraft(current =>
                          current
                            ? { ...current, [key]: event.target.value }
                            : current
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={optionDraft.selected}
                  onChange={event =>
                    setOptionDraft(current =>
                      current
                        ? { ...current, selected: event.target.checked }
                        : current
                    )
                  }
                />
                标记为拟采用方案
              </label>
              {!optionDraft.selected && (
                <label className="block text-sm font-medium">
                  未采用原因
                  <Textarea
                    className="mt-1"
                    value={optionDraft.rejectionReason}
                    onChange={event =>
                      setOptionDraft(current =>
                        current
                          ? {
                              ...current,
                              rejectionReason: event.target.value,
                            }
                          : current
                      )
                    }
                  />
                </label>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => setOptionDraft(null)}>
                  取消
                </Button>
                <Button
                  disabled={
                    !optionDraft.title.trim() ||
                    addOption.isPending ||
                    updateOption.isPending
                  }
                  onClick={() =>
                    run(async () => {
                      const values = {
                        title: optionDraft.title,
                        pros: optionDraft.pros || null,
                        cons: optionDraft.cons || null,
                        cost: optionDraft.cost || null,
                        risk: optionDraft.risk || null,
                        selected: optionDraft.selected,
                        rejectionReason: optionDraft.selected
                          ? null
                          : optionDraft.rejectionReason || null,
                      };
                      if (optionDraft.id) {
                        await updateOption.mutateAsync({
                          optionId: optionDraft.id,
                          expectedVersion: optionDraft.version,
                          expectedDecisionVersion: currentDecisionVersion,
                          expectedProjectVersion: projectVersion,
                          ...values,
                        });
                      } else {
                        await addOption.mutateAsync({
                          decisionId,
                          expectedDecisionVersion: currentDecisionVersion,
                          expectedProjectVersion: projectVersion,
                          ...values,
                        });
                      }
                      setOptionDraft(null);
                    })
                  }
                >
                  {(addOption.isPending || updateOption.isPending) && (
                    <Loader2 className="animate-spin" />
                  )}
                  保存候选方案
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-dashed p-8 text-center text-sm text-slate-500">
      <FileText className="mx-auto mb-2 h-8 w-8 text-slate-300" />
      <p>{text}</p>
    </div>
  );
}
