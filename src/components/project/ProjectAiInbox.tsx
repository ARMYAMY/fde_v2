import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  FileSearch,
  Gavel,
  History,
  ListTodo,
  Loader2,
  ShieldAlert,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type CandidateType =
  "requirement" | "decision" | "action_item" | "risk" | "stakeholder";
type ReviewView = "pending" | "processed";

const candidateTypes: CandidateType[] = [
  "requirement",
  "decision",
  "action_item",
  "risk",
  "stakeholder",
];

const configs: Record<
  CandidateType,
  {
    label: string;
    destination: string;
    color: string;
    icon: typeof ClipboardList;
  }
> = {
  requirement: {
    label: "需求",
    destination: "需求台账",
    color: "border-violet-200 bg-violet-50 text-violet-700",
    icon: ClipboardList,
  },
  decision: {
    label: "决策",
    destination: "决策记录",
    color: "border-amber-200 bg-amber-50 text-amber-700",
    icon: Gavel,
  },
  action_item: {
    label: "任务",
    destination: "项目计划",
    color: "border-blue-200 bg-blue-50 text-blue-700",
    icon: ListTodo,
  },
  risk: {
    label: "风险",
    destination: "项目概览的风险清单",
    color: "border-red-200 bg-red-50 text-red-700",
    icon: ShieldAlert,
  },
  stakeholder: {
    label: "关键人",
    destination: "项目概览的关键人清单",
    color: "border-emerald-200 bg-emerald-50 text-emerald-700",
    icon: Users,
  },
};

const priorityLabels: Record<string, string> = {
  high: "高",
  medium: "中",
  low: "低",
};
const attitudeLabels: Record<string, string> = {
  supportive: "支持",
  neutral: "中立",
  opposed: "反对",
  unknown: "未知",
};

function text(value: unknown) {
  if (value === null || value === undefined || value === "") return "未填写";
  return String(value);
}

function payloadTitle(payload: Record<string, unknown>) {
  return String(
    payload.title ?? payload.description ?? payload.name ?? "AI建议"
  );
}

function destinationHref(
  projectId: number,
  type: CandidateType,
  entityId?: number | null
) {
  if (type === "requirement")
    return `/projects/${projectId}?tab=requirements${entityId ? `&type=requirement&id=${entityId}` : ""}`;
  if (type === "decision")
    return `/projects/${projectId}?tab=decisions${entityId ? `&type=decision&id=${entityId}` : ""}`;
  if (type === "action_item") return `/projects/${projectId}?tab=plan`;
  return `/projects/${projectId}?tab=overview`;
}

function locatorLabel(locator: Record<string, unknown> | null | undefined) {
  if (!locator) return "原文位置";
  if (locator.kind === "docx") return `第 ${locator.paragraph} 段`;
  if (locator.kind === "pdf") return `第 ${locator.page} 页`;
  if (locator.kind === "spreadsheet")
    return `${locator.sheet} · ${locator.range}`;
  if (locator.kind === "image")
    return `图片文字块 ${Number(locator.block) + 1}`;
  return "原文位置";
}

function DetailRow({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="grid gap-1 border-b border-slate-100 py-2.5 last:border-0 sm:grid-cols-[120px_1fr]">
      <span className="text-sm text-slate-500">{label}</span>
      <span className="whitespace-pre-wrap text-sm leading-6 text-slate-800">
        {text(value)}
      </span>
    </div>
  );
}

function CandidateDetails({
  type,
  payload,
}: {
  type: CandidateType;
  payload: Record<string, unknown>;
}) {
  if (type === "requirement")
    return (
      <>
        <DetailRow label="客户原始诉求" value={payload.customerStatement} />
        <DetailRow label="业务价值" value={payload.businessValue} />
        <DetailRow
          label="建议优先级"
          value={priorityLabels[String(payload.priority)] ?? payload.priority}
        />
      </>
    );
  if (type === "decision")
    return (
      <>
        <DetailRow label="要解决的问题" value={payload.problem} />
        <DetailRow label="建议采用方案" value={payload.finalChoice} />
        <DetailRow label="判断依据" value={payload.rationale} />
        {Array.isArray(payload.options) && payload.options.length > 0 && (
          <DetailRow
            label="其他候选方案"
            value={payload.options
              .map((option: Record<string, unknown>) => option.title)
              .join("、")}
          />
        )}
      </>
    );
  if (type === "action_item")
    return (
      <>
        <DetailRow label="任务说明" value={payload.description} />
        <DetailRow label="建议负责人" value={payload.suggestedOwnerName} />
        <DetailRow label="建议截止日期" value={payload.dueDate} />
        <DetailRow
          label="建议优先级"
          value={priorityLabels[String(payload.priority)] ?? payload.priority}
        />
      </>
    );
  if (type === "risk")
    return (
      <>
        <DetailRow label="可能影响" value={payload.impact} />
        <DetailRow
          label="发生可能性"
          value={
            priorityLabels[String(payload.likelihood)] ?? payload.likelihood
          }
        />
        <DetailRow label="建议应对方式" value={payload.mitigation} />
      </>
    );
  return (
    <>
      <DetailRow label="职位" value={payload.title} />
      <DetailRow label="项目角色" value={payload.projectRole} />
      <DetailRow label="关注点" value={payload.concerns} />
      <DetailRow
        label="影响力"
        value={priorityLabels[String(payload.influence)] ?? payload.influence}
      />
      <DetailRow
        label="当前态度"
        value={attitudeLabels[String(payload.attitude)] ?? payload.attitude}
      />
    </>
  );
}

function EvidencePanel({ candidateId }: { candidateId: number }) {
  const evidence = trpc.projectMemory.aiCandidateEvidence.useQuery(
    { candidateId },
    { retry: false }
  );
  if (evidence.isLoading)
    return <p className="py-3 text-sm text-slate-500">正在读取证据…</p>;
  if (!evidence.data)
    return <p className="py-3 text-sm text-red-600">证据暂时无法读取。</p>;
  return (
    <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/70 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-blue-700">
        <FileSearch className="h-4 w-4" />
        <span>{evidence.data.sourceTitle}</span>
        <span>·</span>
        <span>
          {locatorLabel(
            evidence.data.evidenceLocator as Record<string, unknown>
          )}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">
        {evidence.data.evidenceQuote}
      </p>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  value: unknown;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {multiline ? (
        <Textarea
          value={value == null ? "" : String(value)}
          onChange={event => onChange(event.target.value)}
          className="min-h-24"
        />
      ) : (
        <Input
          value={value == null ? "" : String(value)}
          onChange={event => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

function CandidateEditFields({
  type,
  draft,
  setDraft,
}: {
  type: CandidateType;
  draft: Record<string, unknown>;
  setDraft: (next: Record<string, unknown>) => void;
}) {
  const update = (key: string, value: string) =>
    setDraft({ ...draft, [key]: value || null });
  const select = (key: string, options: Array<[string, string]>) => (
    <div className="space-y-1.5">
      <Label>
        {key === "priority"
          ? "优先级"
          : key === "likelihood"
            ? "发生可能性"
            : key === "influence"
              ? "影响力"
              : "当前态度"}
      </Label>
      <select
        className="h-9 w-full rounded-md border bg-white px-3 text-sm"
        value={String(draft[key] ?? "")}
        onChange={event => update(key, event.target.value)}
      >
        {options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
  if (type === "requirement")
    return (
      <>
        <Field
          label="需求标题"
          value={draft.title}
          onChange={v => update("title", v)}
        />
        <Field
          label="客户原始诉求"
          value={draft.customerStatement}
          onChange={v => update("customerStatement", v)}
          multiline
        />
        <Field
          label="业务价值"
          value={draft.businessValue}
          onChange={v => update("businessValue", v)}
          multiline
        />
        {select("priority", [
          ["high", "高"],
          ["medium", "中"],
          ["low", "低"],
        ])}
      </>
    );
  if (type === "decision")
    return (
      <>
        <Field
          label="决策标题"
          value={draft.title}
          onChange={v => update("title", v)}
        />
        <Field
          label="要解决的问题"
          value={draft.problem}
          onChange={v => update("problem", v)}
          multiline
        />
        <Field
          label="建议采用方案"
          value={draft.finalChoice}
          onChange={v => update("finalChoice", v)}
          multiline
        />
        <Field
          label="判断依据"
          value={draft.rationale}
          onChange={v => update("rationale", v)}
          multiline
        />
      </>
    );
  if (type === "action_item")
    return (
      <>
        <Field
          label="任务标题"
          value={draft.title}
          onChange={v => update("title", v)}
        />
        <Field
          label="任务说明"
          value={draft.description}
          onChange={v => update("description", v)}
          multiline
        />
        <Field
          label="建议负责人"
          value={draft.suggestedOwnerName}
          onChange={v => update("suggestedOwnerName", v)}
        />
        <Field
          label="建议截止日期"
          value={draft.dueDate}
          onChange={v => update("dueDate", v)}
        />
        {select("priority", [
          ["high", "高"],
          ["medium", "中"],
          ["low", "低"],
        ])}
      </>
    );
  if (type === "risk")
    return (
      <>
        <Field
          label="风险描述"
          value={draft.description}
          onChange={v => update("description", v)}
          multiline
        />
        <Field
          label="可能影响"
          value={draft.impact}
          onChange={v => update("impact", v)}
          multiline
        />
        {select("likelihood", [
          ["high", "高"],
          ["medium", "中"],
          ["low", "低"],
        ])}
        <Field
          label="建议应对方式"
          value={draft.mitigation}
          onChange={v => update("mitigation", v)}
          multiline
        />
      </>
    );
  return (
    <>
      <Field
        label="姓名"
        value={draft.name}
        onChange={v => update("name", v)}
      />
      <Field
        label="职位"
        value={draft.title}
        onChange={v => update("title", v)}
      />
      <Field
        label="项目角色"
        value={draft.projectRole}
        onChange={v => update("projectRole", v)}
      />
      <Field
        label="关注点"
        value={draft.concerns}
        onChange={v => update("concerns", v)}
        multiline
      />
      {select("influence", [
        ["high", "高"],
        ["medium", "中"],
        ["low", "低"],
      ])}
      {select("attitude", [
        ["supportive", "支持"],
        ["neutral", "中立"],
        ["opposed", "反对"],
        ["unknown", "未知"],
      ])}
    </>
  );
}

export function ProjectAiInbox({
  projectId,
  onChanged,
}: {
  projectId: number;
  onChanged: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [view, setView] = useState<ReviewView>("pending");
  const [type, setType] = useState<CandidateType | undefined>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expandedEvidence, setExpandedEvidence] = useState<Set<number>>(
    new Set()
  );
  const [phaseByCandidate, setPhaseByCandidate] = useState<
    Record<number, number>
  >({});
  const [batchPhaseId, setBatchPhaseId] = useState<number | undefined>();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, unknown>>({});
  const [localError, setLocalError] = useState("");
  const [notice, setNotice] = useState<{ text: string; href?: string } | null>(
    null
  );

  const queue = trpc.projectMemory.aiReviewQueue.useQuery(
    { projectId, type, view },
    { retry: false }
  );
  const editEvidence = trpc.projectMemory.aiCandidateEvidence.useQuery(
    { candidateId: editingId ?? 1 },
    { enabled: editingId !== null, retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false });
  const phases = useMemo(() => plan.data?.phases ?? [], [plan.data]);
  const accept = trpc.projectMemory.acceptAiCandidate.useMutation();
  const batchAccept = trpc.projectMemory.batchAcceptAiCandidates.useMutation();
  const reject = trpc.projectMemory.rejectAiCandidate.useMutation();
  const items = queue.data?.items ?? [];
  const selectedItems = items.filter(item => selected.has(item.id));
  const eligibleItems = items.filter(item => !item.duplicateOfId);

  const refresh = async () => {
    setSelected(new Set());
    await Promise.all([
      utils.projectMemory.aiReviewQueue.invalidate(),
      utils.projectMemory.aiInbox.invalidate(),
      utils.project.getOverview.invalidate({ projectId }),
      onChanged(),
    ]);
  };
  const busy = accept.isPending || batchAccept.isPending || reject.isPending;

  const acceptOne = async (
    candidate: (typeof items)[number],
    targetMode?: "draft" | "confirm",
    editedPayload?: Record<string, unknown>
  ) => {
    const result = await accept.mutateAsync({
      candidateId: candidate.id,
      expectedVersion: candidate.version,
      targetMode,
      editedPayload,
      phaseId: phaseByCandidate[candidate.id],
    });
    const candidateType = candidate.candidateType as CandidateType;
    setNotice({
      text: `已写入${configs[candidateType].destination}`,
      href: destinationHref(projectId, candidateType, result.entityId),
    });
    await refresh();
  };

  const acceptBatch = async (
    candidates: typeof items,
    targetMode?: "draft" | "confirm"
  ) => {
    if (!type || !candidates.length) return;
    setLocalError("");
    await batchAccept.mutateAsync({
      projectId,
      type,
      items: candidates.map(candidate => ({
        candidateId: candidate.id,
        expectedVersion: candidate.version,
      })),
      targetMode,
      phaseId: batchPhaseId,
    });
    setNotice({
      text: `已将 ${candidates.length} 条${configs[type].label}写入${configs[type].destination}`,
      href: destinationHref(projectId, type),
    });
    await refresh();
  };

  const toggleSelected = (id: number) => {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const editingCandidate = items.find(item => item.id === editingId);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-violet-200 bg-gradient-to-r from-violet-50 via-white to-blue-50 p-5">
        <div className="flex items-center gap-2 text-lg font-semibold text-violet-950">
          <Bot className="h-5 w-5" />
          AI审核中心
        </div>
        <p className="mt-1 text-sm leading-6 text-violet-700">
          这里是AI从项目资料中整理出的建议。请确认建议是否正确；确认后，系统会按类型写入对应的正式项目板块。
        </p>
        <div className="mt-4 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-5">
          {candidateTypes.map(candidateType => {
            const config = configs[candidateType];
            const Icon = config.icon;
            return (
              <div
                key={candidateType}
                className="flex items-center gap-2 rounded-lg border bg-white/80 px-3 py-2"
              >
                <Icon className="h-4 w-4 text-slate-500" />
                <span>{config.label}</span>
                <ArrowRight className="h-3 w-3 text-slate-300" />
                <span className="text-slate-500">{config.destination}</span>
              </div>
            );
          })}
        </div>
      </div>

      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            {notice.text}
          </span>
          {notice.href && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate(notice.href!)}
            >
              立即查看
              <ArrowRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex gap-2">
          <Button
            variant={view === "pending" ? "default" : "outline"}
            onClick={() => {
              setView("pending");
              setSelected(new Set());
            }}
          >
            <Sparkles className="h-4 w-4" />
            待处理 {view === "pending" ? (queue.data?.total ?? "") : ""}
          </Button>
          <Button
            variant={view === "processed" ? "default" : "outline"}
            onClick={() => {
              setView("processed");
              setSelected(new Set());
            }}
          >
            <History className="h-4 w-4" />
            已处理
          </Button>
        </div>
        {view === "pending" && !type && (
          <span className="text-xs text-slate-500">
            选择一个类型后，可一键确认同类建议
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={!type ? "default" : "outline"}
          onClick={() => {
            setType(undefined);
            setSelected(new Set());
          }}
        >
          全部 {queue.data?.total ?? 0}
        </Button>
        {candidateTypes.map(candidateType => (
          <Button
            key={candidateType}
            size="sm"
            variant={type === candidateType ? "default" : "outline"}
            onClick={() => {
              setType(candidateType);
              setSelected(new Set());
            }}
          >
            {configs[candidateType].label}{" "}
            {queue.data?.counts[candidateType] ?? 0}
          </Button>
        ))}
      </div>

      {view === "pending" && type && eligibleItems.length > 0 && (
        <div className="sticky top-2 z-10 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selectedItems.length === eligibleItems.length}
                onCheckedChange={checked =>
                  setSelected(
                    checked
                      ? new Set(eligibleItems.map(item => item.id))
                      : new Set()
                  )
                }
              />
              已选择 {selectedItems.length} / {eligibleItems.length} 条
              {configs[type].label}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {type === "action_item" && (
                <select
                  className="h-9 rounded-md border bg-white px-3 text-sm"
                  value={batchPhaseId ?? ""}
                  onChange={event =>
                    setBatchPhaseId(Number(event.target.value) || undefined)
                  }
                >
                  <option value="">先选择任务所属阶段</option>
                  {phases.map(phase => (
                    <option key={phase.id} value={phase.id}>
                      {phase.code} · {phase.title}
                    </option>
                  ))}
                </select>
              )}
              {type === "requirement" || type === "decision" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || selectedItems.length === 0}
                  onClick={() => acceptBatch(selectedItems, "draft")}
                >
                  批量保存草稿
                </Button>
              ) : null}
              <Button
                size="sm"
                disabled={
                  busy ||
                  selectedItems.length === 0 ||
                  (type === "action_item" && !batchPhaseId)
                }
                onClick={() =>
                  acceptBatch(
                    selectedItems,
                    type === "requirement" || type === "decision"
                      ? "confirm"
                      : undefined
                  )
                }
              >
                {batchAccept.isPending ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Check />
                )}
                一键确认所选 {selectedItems.length} 条
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  busy ||
                  eligibleItems.length === 0 ||
                  (type === "action_item" && !batchPhaseId)
                }
                onClick={() =>
                  acceptBatch(
                    eligibleItems,
                    type === "requirement" || type === "decision"
                      ? "confirm"
                      : undefined
                  )
                }
              >
                一键确认本类全部 {eligibleItems.length} 条
              </Button>
            </div>
          </div>
        </div>
      )}

      {queue.isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="animate-spin" />
        </div>
      ) : !items.length ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-slate-500">
            {view === "pending"
              ? "当前没有待处理的AI建议。"
              : "还没有已处理记录。"}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map(candidate => {
            const candidateType = candidate.candidateType as CandidateType;
            const config = configs[candidateType];
            const Icon = config.icon;
            const payload = candidate.payloadJson as Record<string, unknown>;
            const evidenceOpen = expandedEvidence.has(candidate.id);
            const processed = candidate.status !== "pending";
            return (
              <Card
                key={candidate.id}
                className="overflow-hidden border-slate-200 shadow-sm"
              >
                <CardContent className="p-0">
                  <div className="flex gap-3 p-4 sm:p-5">
                    {view === "pending" && type && !candidate.duplicateOfId && (
                      <Checkbox
                        className="mt-1"
                        checked={selected.has(candidate.id)}
                        onCheckedChange={() => toggleSelected(candidate.id)}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className={config.color}>
                              <Icon className="mr-1 h-3.5 w-3.5" />
                              AI识别的{config.label}
                            </Badge>
                            {processed && (
                              <Badge
                                variant={
                                  candidate.status === "accepted"
                                    ? "default"
                                    : "secondary"
                                }
                              >
                                {candidate.status === "accepted"
                                  ? "已确认"
                                  : "已拒绝"}
                              </Badge>
                            )}
                          </div>
                          <h3 className="mt-3 text-base font-semibold leading-6 text-slate-950 sm:text-lg">
                            {payloadTitle(payload)}
                          </h3>
                        </div>
                        <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                          确认后写入：
                          <strong className="text-slate-900">
                            {config.destination}
                          </strong>
                        </div>
                      </div>

                      <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50/60 px-4">
                        <CandidateDetails
                          type={candidateType}
                          payload={payload}
                        />
                      </div>

                      {candidate.duplicateOfId && (
                        <div className="mt-3 flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>
                            系统发现可能重复的已有记录。请逐条检查后选择“关联到已有记录”，此项不会参加批量新建。
                          </span>
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs text-slate-500">
                        <span>资料来源：{candidate.sourceTitle}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() =>
                            setExpandedEvidence(current => {
                              const next = new Set(current);
                              if (next.has(candidate.id))
                                next.delete(candidate.id);
                              else next.add(candidate.id);
                              return next;
                            })
                          }
                        >
                          {evidenceOpen ? "收起证据" : "查看证据"}
                          <ChevronDown
                            className={`h-3.5 w-3.5 transition-transform ${evidenceOpen ? "rotate-180" : ""}`}
                          />
                        </Button>
                      </div>
                      {evidenceOpen && (
                        <EvidencePanel candidateId={candidate.id} />
                      )}

                      {processed ? (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
                          <span className="text-slate-500">
                            {candidate.reviewerName
                              ? `${candidate.reviewerName} · `
                              : ""}
                            {candidate.reviewedAt
                              ? new Date(candidate.reviewedAt).toLocaleString(
                                  "zh-CN",
                                  { hour12: false }
                                )
                              : ""}
                            {candidate.status === "rejected" &&
                            candidate.reviewReason
                              ? ` · 原因：${candidate.reviewReason}`
                              : ""}
                          </span>
                          {candidate.status === "accepted" &&
                            candidate.acceptedEntityId && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  navigate(
                                    destinationHref(
                                      projectId,
                                      candidateType,
                                      candidate.acceptedEntityId
                                    )
                                  )
                                }
                              >
                                查看已写入内容{" "}
                                <ArrowRight className="h-4 w-4" />
                              </Button>
                            )}
                        </div>
                      ) : (
                        <div className="mt-4 space-y-3">
                          {candidateType === "action_item" && (
                            <select
                              className="h-9 w-full rounded-md border bg-white px-3 text-sm"
                              value={phaseByCandidate[candidate.id] ?? ""}
                              onChange={event =>
                                setPhaseByCandidate(current => ({
                                  ...current,
                                  [candidate.id]: Number(event.target.value),
                                }))
                              }
                            >
                              <option value="">
                                选择任务所属项目阶段（必选）
                              </option>
                              {phases.map(phase => (
                                <option key={phase.id} value={phase.id}>
                                  {phase.code} · {phase.title}
                                </option>
                              ))}
                            </select>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              disabled={
                                busy ||
                                (candidateType === "action_item" &&
                                  !phaseByCandidate[candidate.id])
                              }
                              onClick={() =>
                                acceptOne(
                                  candidate,
                                  candidateType === "requirement" ||
                                    candidateType === "decision"
                                    ? "confirm"
                                    : undefined
                                )
                              }
                            >
                              <Check /> 确认并写入{config.destination}
                            </Button>
                            {(candidateType === "requirement" ||
                              candidateType === "decision") && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => acceptOne(candidate, "draft")}
                              >
                                保存为草稿
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setEditingId(candidate.id);
                                setEditDraft({ ...payload });
                              }}
                            >
                              修改后确认
                            </Button>
                            {candidate.duplicateOfId && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={async () => {
                                  await accept.mutateAsync({
                                    candidateId: candidate.id,
                                    expectedVersion: candidate.version,
                                    existingEntityId: candidate.duplicateOfId!,
                                  });
                                  setNotice({
                                    text: `证据已关联到已有${config.label}`,
                                    href: destinationHref(
                                      projectId,
                                      candidateType,
                                      candidate.duplicateOfId
                                    ),
                                  });
                                  await refresh();
                                }}
                              >
                                关联到已有记录
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600"
                              disabled={busy}
                              onClick={async () => {
                                const reason = window.prompt("请填写拒绝原因");
                                if (!reason?.trim()) return;
                                await reject.mutateAsync({
                                  candidateId: candidate.id,
                                  expectedVersion: candidate.version,
                                  reason,
                                });
                                setNotice({
                                  text: `已拒绝这条${config.label}建议`,
                                });
                                await refresh();
                              }}
                            >
                              <X /> 拒绝
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={editingId !== null}
        onOpenChange={open => !open && setEditingId(null)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>修改AI建议后确认</DialogTitle>
            <DialogDescription>
              只修改需要纠正的业务内容。资料来源和原文证据不会被覆盖。
            </DialogDescription>
          </DialogHeader>
          {editingCandidate && (
            <div className="space-y-4">
              <CandidateEditFields
                type={editingCandidate.candidateType as CandidateType}
                draft={editDraft}
                setDraft={setEditDraft}
              />
              {editingCandidate.candidateType === "action_item" && (
                <select
                  className="h-9 w-full rounded-md border bg-white px-3 text-sm"
                  value={phaseByCandidate[editingCandidate.id] ?? ""}
                  onChange={event =>
                    setPhaseByCandidate(current => ({
                      ...current,
                      [editingCandidate.id]: Number(event.target.value),
                    }))
                  }
                >
                  <option value="">选择任务所属项目阶段（必选）</option>
                  {phases.map(phase => (
                    <option key={phase.id} value={phase.id}>
                      {phase.code} · {phase.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingId(null)}>
              取消
            </Button>
            <Button
              disabled={
                busy ||
                editEvidence.isLoading ||
                !editEvidence.data ||
                (editingCandidate?.candidateType === "action_item" &&
                  !phaseByCandidate[editingCandidate.id])
              }
              onClick={async () => {
                if (!editingCandidate || !editEvidence.data) return;
                try {
                  setLocalError("");
                  const editedPayload = {
                    ...editDraft,
                    sourceDocumentId: editEvidence.data.sourceDocumentId,
                    evidenceQuote: editEvidence.data.evidenceQuote,
                    evidenceLocator: editEvidence.data.evidenceLocator,
                  };
                  await acceptOne(
                    editingCandidate,
                    editingCandidate.candidateType === "requirement" ||
                      editingCandidate.candidateType === "decision"
                      ? "confirm"
                      : undefined,
                    editedPayload
                  );
                  setEditingId(null);
                } catch (error) {
                  setLocalError(
                    error instanceof Error
                      ? error.message
                      : "修改后的内容无法保存"
                  );
                }
              }}
            >
              修改后确认并写入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {(localError ||
        accept.error ||
        batchAccept.error ||
        reject.error ||
        queue.error) && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-600">
          {localError ||
            accept.error?.message ||
            batchAccept.error?.message ||
            reject.error?.message ||
            queue.error?.message}
        </p>
      )}
    </div>
  );
}
