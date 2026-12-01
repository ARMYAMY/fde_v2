import { useRef, useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { isBrowserProject } from "./demo/enabled";
import { useNavigate } from "react-router";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { trpc } from "@/providers/trpc";
import { useProjectLocal } from "./localState";
import type { Presentation } from "./catalog";
import { emptyPlanning } from "./PlanModel";
import { emptyOverview } from "./OverviewData";
import { OverviewArchitecture } from "./OverviewArchitecture";
import { isBrowserProject } from "./demo/enabled";

const overviewFields = [
  ["background", "项目背景"],
  ["objective", "项目目标"],
  ["scope", "项目范围"],
  ["acceptance", "完成标准"],
] as const;
const panel = "min-w-0 rounded-xl border bg-white p-4 sm:p-5";

function EditableText({
  value,
  label,
  limit,
  editable,
  compact = false,
  onSave,
}: {
  value: string;
  label: string;
  limit: number;
  editable: boolean;
  compact?: boolean;
  onSave: (value: string, original: string) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const original = useRef("");
  const saving = useRef(false);
  const notify = useNotify();
  const active = draft !== null && editable;
  async function commit() {
    if (saving.current || draft === null || !editable) return;
    if (draft === original.current) {
      setDraft(null);
      return;
    }
    if (Array.from(draft).length > limit) return;
    saving.current = true;
    setBusy(true);
    try {
      await onSave(draft, original.current);
      setDraft(null);
      notify.success("已保存", undefined, {
        dedupeKey: "project-overview-saved",
      });
    } catch (error) {
      notify.error(
        "保存失败",
        error instanceof Error ? error.message : "请重新尝试"
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const floor = compact ? null : (
    <span
      aria-hidden
      className="invisible pointer-events-none col-start-1 row-start-1 select-none"
    >
      {"字".repeat(150)}
    </span>
  );
  const base =
    "fo-text w-full whitespace-pre-wrap break-words rounded-md text-left text-sm leading-6";
  if (active)
    return (
      <div>
        <textarea
          autoFocus
          aria-label={label}
          disabled={busy}
          value={draft}
          rows={compact ? 2 : 4}
          className={base + " border bg-zinc-50 p-2 focus:outline-red-400"}
          onBlur={() => void commit()}
          onKeyDown={e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              setDraft(null);
            }
          }}
          onChange={e => setDraft(e.target.value)}
        />
        <div
          className={
            "text-right text-xs " +
            (Array.from(draft).length > limit
              ? "text-red-600"
              : "text-zinc-500")
          }
        >
          {Array.from(draft).length}/{limit}
          {Array.from(draft).length > limit && " · 超出字数，尚未保存"}
        </div>
      </div>
    );
  if (!editable)
    return (
      <div className={base + " grid"}>
        {floor}
        <p className="col-start-1 row-start-1 self-start">{value || "—"}</p>
      </div>
    );
  return (
    <button
      type="button"
      className={base + " grid focus-visible:ring-2"}
      aria-label={"编辑" + label}
      onClick={() => {
        original.current = value;
        setDraft(value);
      }}
    >
      {floor}
      <span className="fo-editable-value col-start-1 row-start-1 self-start">
        {value || (
          <span className="text-zinc-400">
            点击填写{compact ? "关键事项" : label}
          </span>
        )}
      </span>
    </button>
  );
}

export function FusionOverview({
  projectId,
  canEdit,
}: {
  projectId: number;
  canEdit: boolean;
}) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const overview = trpc.project.getOverview.useQuery(
    { projectId },
    { retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false });
  const update = trpc.project.update.useMutation();
  const [model, save] = useProjectLocal(projectId, "overview", emptyOverview);
  const [planning] = useProjectLocal(projectId, "planning", emptyPlanning);
  const [presentation] = useProjectLocal<Presentation>(
    projectId,
    "presentation",
    {}
  );
  const activeOwner =
    isBrowserProject(projectId) &&
    presentation.owner?.baseOwnerId === overview.data?.project.ownerUserId &&
    presentation.owner
      ? presentation.owner.id
      : overview.data?.project.ownerUserId;
  const [peopleOpen, setPeopleOpen] = useState(false);
  const confirm = useConfirm();
  const data = overview.data;
  if (!data)
    return (
      <div className={panel} role="status">
        {overview.isLoading
          ? "正在加载项目概览…"
          : overview.error?.message || "项目概览暂时无法读取"}
      </div>
    );
  const tasks = [
    ...(plan.data?.phases.flatMap(phase => phase.tasks) ?? []),
    ...(plan.data?.unassignedTasks ?? []),
  ].filter(
    t =>
      !planning.hiddenTasks.includes(t.id) &&
      (!t.requirements.length ||
        t.requirements.some(r => !planning.hiddenRequirements.includes(r.id)))
  );
  const members = data.members.map((member, index) => {
    const own = tasks.filter(
      t =>
        t.ownerUserId === member.userId ||
        planning.collaborators[t.id]?.includes(member.userId)
    );
    const current =
      own.find(t => t.status === "blocked") ??
      own.find(t => t.status === "in_progress") ??
      own.find(t => t.status === "not_started");
    return {
      color: ["rose", "blue", "violet"][index % 3],
      id: member.userId,
      name: member.displayName || member.username,
      role: member.userId === activeOwner ? "项目负责人" : "项目成员",
      current,
    };
  });
  const personCard = (member: (typeof members)[number], inDialog: boolean) => {
    const t = member.current;
    const blocked = t?.status === "blocked";
    const status = t
      ? (t.ownerUserId !== member.id
          ? "正在协作："
          : t.status === "not_started"
            ? "待处理："
            : "正在处理：") + t.title
      : plan.isError
        ? "任务信息暂时无法读取"
        : "暂无进行中的任务";
    return (
      <button
        key={member.id}
        type="button"
        disabled={inDialog && !t}
        className={
          "fo-person" +
          (inDialog ? " is-detail" : "") +
          (blocked ? " is-blocked" : "")
        }
        title={(blocked ? "受阻 · " : "") + status}
        aria-label={
          member.name +
          "，" +
          member.role +
          "，" +
          (blocked ? "受阻，" : "") +
          status
        }
        aria-haspopup={inDialog ? undefined : "dialog"}
        onClick={() => {
          if (!inDialog) {
            setPeopleOpen(true);
            return;
          }
          if (!t) return;
          setPeopleOpen(false);
          const req = t.requirements.find(
            r => !planning.hiddenRequirements.includes(r.id)
          );
          navigate(
            "/projects/" +
              projectId +
              (req ? "?tab=requirements&requirement=" + req.id : "?tab=plan") +
              "&task=" +
              t.id
          );
        }}
      >
        <span className="flex items-center gap-2">
          <span className={"fo-avatar " + member.color}>
            {member.name.slice(0, 1)}
          </span>
          <strong className="truncate text-sm">{member.name}</strong>
          <span className="shrink-0 text-xs text-zinc-500">{member.role}</span>
        </span>
        <span className="fo-activity">
          {blocked && <span className="fo-blocked">受阻</span>}
          {status}
        </span>
      </button>
    );
  };
  return (
    <div className="fo-overview">
      <div className="fo-top">
        <section className={panel + " fo-summary"}>
          <h2 className="mb-4 font-semibold">项目总览</h2>
          <div className="fo-summary-fields">
            {overviewFields.map(([key, label]) => (
              <section key={key}>
                <h3 className="mb-1 text-xs text-zinc-500">{label}</h3>
                <EditableText
                  label={label}
                  value={
                    key === "acceptance" && isBrowserProject(projectId)
                      ? model.acceptance
                      : data.project[key] || ""
                  }
                  limit={500}
                  editable={canEdit}
                  onSave={async (value, original) => {
                    if (key === "acceptance" && isBrowserProject(projectId)) {
                      save(prev => ({ ...prev, acceptance: value }));
                      return;
                    }
                    const current = await utils.project.get.fetch(
                      { projectId },
                      { staleTime: 0 }
                    );
                    if ((current.project[key] || "") !== original) {
                      await overview.refetch();
                      throw Error(label + "已发生变化，请核对最新内容");
                    }
                    try {
                      await update.mutateAsync({
                        projectId,
                        expectedVersion: current.project.version,
                        [key]: value.trim() ? value : null,
                      });
                    } catch (error) {
                      // A definitive server rejection must retain the draft.
                      if (error instanceof TRPCClientError && error.data?.code) throw error;
                      // A lost response does not imply rollback. Read back once, never auto-retry a write.
                      const actual = await utils.project.get.fetch({ projectId }, { staleTime: 0 })
                        .catch(() => null);
                      if (!actual) throw Error("未能确认保存结果，请恢复连接后核对，输入已保留");
                      if (actual.project.version <= current.project.version ||
                          (actual.project[key] || "") !== value.trim()) throw error;
                    }
                    await Promise.all([
                      utils.project.getOverview.invalidate({ projectId }),
                      utils.project.get.invalidate({ projectId }),
                      utils.project.list.invalidate(),
                    ]);
                  }}
                />
                {key === "acceptance" && !isBrowserProject(projectId) &&
                  model.acceptance && model.acceptance !== (data.project.acceptance || "") && (
                    <details className="mt-2 text-xs text-zinc-500">
                      <summary className="cursor-pointer">本机旧草稿（未同步）</summary>
                      <p className="mt-2">核对后可复制到完成标准中编辑，离开输入框后保存。</p>
                      <p className="mt-2 whitespace-pre-wrap break-words select-text">{model.acceptance}</p>
                    </details>
                  )}
              </section>
            ))}
          </div>
        </section>
        <div className="fo-side">
          <section className={panel}>
            <h2 className="mb-4 font-semibold">成员近况</h2>
            <div className="fo-member-grid">
              {members.map(m => personCard(m, false))}
            </div>
            {!members.length && (
              <span className="text-sm text-zinc-400">暂无项目成员</span>
            )}
          </section>
          <section className={panel + " fo-key-panel"}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold">关键事项</h2>
              {canEdit && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    save(prev => ({
                      ...prev,
                      keyItems: [
                        ...prev.keyItems,
                        { id: crypto.randomUUID(), text: "新关键事项" },
                      ],
                    }))
                  }
                >
                  <Plus />
                  添加关键事项
                </Button>
              )}
            </div>
            <div
              className="fo-key-list"
              role="region"
              aria-label="关键事项卡片"
              tabIndex={0}
            >
              {model.keyItems.map((item, i) => (
                <article key={item.id} className="fo-key-card">
                  <span className="text-sm leading-6 text-zinc-400">
                    {i + 1}.
                  </span>
                  <div className="min-w-0 flex-1">
                    <EditableText
                      label={"关键事项 " + (i + 1)}
                      value={item.text}
                      compact
                      limit={200}
                      editable={canEdit}
                      onSave={text =>
                        save(prev => ({
                          ...prev,
                          keyItems: prev.keyItems.map(r =>
                            r.id === item.id ? { ...r, text } : r
                          ),
                        }))
                      }
                    />
                  </div>
                  {canEdit && (
                    <button
                      aria-label={"删除关键事项 " + (i + 1)}
                      className="text-zinc-400 hover:text-red-600"
                      onClick={async () => {
                        if (
                          await confirm({
                            title: "删除这条关键事项？",
                            details: (
                              <p className="break-words text-base leading-6">
                                {item.text}
                              </p>
                            ),
                            confirmLabel: "删除",
                            tone: "danger",
                          })
                        )
                          save(prev => ({
                            ...prev,
                            keyItems: prev.keyItems.filter(
                              r => r.id !== item.id
                            ),
                          }));
                      }}
                    >
                      <X className="size-4" />
                    </button>
                  )}
                </article>
              ))}
              {!model.keyItems.length && (
                <p className="text-sm text-zinc-400">暂无关键事项</p>
              )}
            </div>
          </section>
        </div>
      </div>
      <OverviewArchitecture {...{ projectId, canEdit, model, save }} />
      <Dialog open={peopleOpen} onOpenChange={setPeopleOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="fo-dialog fo-members-dialog"
        >
          <DialogHeader>
            <DialogTitle>成员近况</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            {members.map(m => personCard(m, true))}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPeopleOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
