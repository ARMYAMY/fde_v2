import { EditableText } from "./EditableText";
import { OverviewKeyItems } from "./OverviewKeyItems";
import { useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  const plan = trpc.projectPlan.list.useQuery({ projectId }, { retry: false, staleTime: 0 });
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
      (!isBrowserProject(projectId) || !planning.hiddenTasks.includes(t.id)) &&
      (!t.requirements.length ||
        t.requirements.some(r => !isBrowserProject(projectId) || !planning.hiddenRequirements.includes(r.id)))
  );
  const members = data.members.map((member, index) => {
    const own = tasks.filter(
      t =>
        t.ownerUserId === member.userId ||
        t.collaborators?.some(person => person.userId === member.userId)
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
          {blocked && t.blockerNote && <span className="block text-xs" style={{ overflowWrap: "anywhere" }}>受阻原因：{t.blockerNote}</span>}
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
            <OverviewKeyItems {...{ projectId, canEdit, model, save }} />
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
