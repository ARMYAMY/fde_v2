import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { useConfirm } from "@/components/common/AppConfirm";
import { isBrowserProject } from "./demo/enabled";
import { demoPeople } from "./demo/people";
import { Button } from "@/components/ui/button";
import { fusionStages } from "./stages";
import { mutateProjectLocalBatch, useProjectLocal } from "./localState";
import {
  presentationValues,
  type Presentation,
  type ProjectDetail,
} from "./catalog";

export function CatalogRow({
  detail,
  mine,
  userId,
}: {
  detail: ProjectDetail;
  mine: boolean;
  userId: number;
}) {
  const { project, abilities, members } = detail;
  const id = project.id;
  const [extra, saveExtra] = useProjectLocal<Presentation>(
    id,
    "presentation",
    {}
  );
  const shown = presentationValues(detail, extra);
  const [editor, setEditor] = useState<"owner" | "members" | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const navigate = useNavigate();
  const notify = useNotify();
  const confirm = useConfirm();
  const utils = trpc.useUtils();
  const cache = useQueryClient();
  const stages = trpc.stage.list.useQuery(
    {
      stageType:
        project.businessType === "opportunity" ? "opportunity" : "project",
    },
    { enabled: abilities.canEdit && !isBrowserProject(id) }
  );
  const people = trpc.project.availableMembers.useQuery(undefined, {
    enabled: !!editor && abilities.canManage && !isBrowserProject(id),
  });
  const stageMutation = trpc.project.changeStage.useMutation();
  const statusMutation = trpc.project.changeStatus.useMutation();
  const blockedMutation = trpc.project.changeBlocked.useMutation();
  const ownerMutation = trpc.project.transferOwner.useMutation();
  const addMember = trpc.project.addMember.useMutation();
  const removeMember = trpc.project.removeMember.useMutation();
  const team = members.filter(member => member.userId !== shown.ownerId);
  if (
    mine &&
    project.ownerUserId !== userId &&
    !members.some(member => member.userId === userId) &&
    shown.ownerId !== userId
  )
    return null;

  const refresh = () =>
    Promise.all([
      utils.project.get.invalidate({ projectId: id }),
      utils.project.getOverview.invalidate({ projectId: id }),
      utils.project.list.invalidate(),
      cache.invalidateQueries({ queryKey: ["fusion-project-catalog", userId] }),
    ]);
  async function commit(
    action: () => Promise<void>,
    local = false,
    isApplied?: (current: ProjectDetail) => boolean
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
      await refresh();
      notify.success(local ? "已保存在当前浏览器" : "已保存");
    } catch (error) {
      let actual: ProjectDetail | undefined;
      if (isApplied) {
        try {
          actual = await utils.client.project.get.query({ projectId: id });
        } catch {
          // A lost response can follow either a commit or a failed write.
        }
      }
      await refresh();
      if (actual && isApplied?.(actual)) notify.success("已保存");
      else if (isApplied && !actual)
        notify.error("无法确认保存结果", "请刷新后查看当前数据");
      else
        notify.error(
          "保存失败",
          error instanceof Error ? error.message : "请重试"
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function selectStage(name: string) {
    const selectedStage = stages.data?.find(stage => stage.name === name);
    void commit(
      async () => {
        if (!isBrowserProject(id)) {
          if (!selectedStage) throw Error("该阶段尚未配置，请刷新后重试");
          await stageMutation.mutateAsync({
            projectId: id,
            expectedVersion: project.version,
            stageId: selectedStage.id,
            reason: "从项目列表调整阶段",
          });
        } else {
          saveExtra(old => ({
            ...old,
            stage: { baseStageId: project.stageId, name },
          }));
        }
      },
      isBrowserProject(id),
      isBrowserProject(id)
        ? undefined
        : current => current.project.stageId === selectedStage?.id
    );
  }
  function selectStatus(name: string) {
    const next =
      name === "已结项" ? "completed" : name === "暂停" ? "on_hold" : "active";
    void commit(
      async () => {
        if (!isBrowserProject(id) && name === "受阻") {
          await blockedMutation.mutateAsync({
            projectId: id,
            expectedVersion: project.version,
            blocked: true,
            reason: "从项目列表标记受阻",
          });
          return;
        }
        if (
          !isBrowserProject(id) &&
          next === "active" &&
          project.status === "active" &&
          project.isBlocked
        ) {
          await blockedMutation.mutateAsync({
            projectId: id,
            expectedVersion: project.version,
            blocked: false,
            reason: "从项目列表解除受阻",
          });
          return;
        }
        if (next !== project.status)
          await statusMutation.mutateAsync({
            projectId: id,
            expectedVersion: project.version,
            status: next,
            reason: "从项目列表调整状态",
          });
        if (isBrowserProject(id))
          saveExtra(old => ({ ...old, blocked: name === "受阻" }));
      },
      isBrowserProject(id),
      isBrowserProject(id)
        ? undefined
        : current =>
            current.project.status === next &&
            current.project.isBlocked === (name === "受阻" ? 1 : 0)
    );
  }
  const accounts = isBrowserProject(id) ? demoPeople : (people.data ?? []);
  const personLabel = (p: { displayName: string | null; username: string }) =>
    p.displayName || p.username;
  const peopleList = new Map(accounts.map(m => [m.id, personLabel(m)]));
  members.forEach(m => peopleList.set(m.userId, personLabel(m)));
  const allPeople = Array.from(peopleList);
  const currentMemberIds = [
    ...new Set([shown.ownerId, ...members.map(m => m.userId)]),
  ];
  const statusClass =
    shown.status === "受阻"
      ? "blocked"
      : shown.status === "进行中"
        ? "active"
        : "done";
  const rowName = project.name;
  const toggleEditor = (kind: "owner" | "members", open: boolean) => {
    if (busy) return;
    if (open) setSelected(currentMemberIds);
    setEditor(open ? kind : null);
  };
  async function chooseOwner(personId: number, name: string) {
    setEditor(null);
    if (
      personId === shown.ownerId ||
      !(await confirm({
        title: "确认更换项目负责人？",
        description: `是否将「${rowName}」的项目负责人由${shown.ownerName}更换为${name}？`,
        confirmLabel: "确认更换",
      }))
    )
      return;
    void commit(
      async () => {
        if (isBrowserProject(id)) {
          const { readBrowserData } = await import("./demo/data");
          const state = readBrowserData(userId);
          const sample = state.detail;
          if (sample.project.version !== project.version)
            throw Error("项目已更新，请重新选择负责人");
          const chosen = demoPeople.find(m => m.id === personId);
          if (!chosen) throw Error("找不到该成员");
          const existing = sample.members.find(m => m.userId === personId);
          sample.members.forEach(m => {
            if (m.role === "owner") m.role = "fde";
          });
          if (existing) existing.role = "owner";
          else
            sample.members.push({
              ...sample.members[0],
              id: Math.max(0, ...sample.members.map(m => m.id)) + 1,
              userId: personId,
              username: chosen.username,
              displayName: name,
              role: "owner",
              joinedAt: new Date(),
            });
          sample.project.ownerUserId = personId;
          sample.ownerName = name;
          sample.project.version++;
          sample.project.updatedAt = new Date();
          mutateProjectLocalBatch(userId, id, { browserData: state });
        } else {
          await ownerMutation.mutateAsync({
            projectId: id,
            ownerUserId: personId,
            expectedVersion: project.version,
          });
        }
      },
      isBrowserProject(id),
      isBrowserProject(id)
        ? undefined
        : current => current.project.ownerUserId === personId
    );
  }
  function saveMembers() {
    void commit(async () => {
      if (isBrowserProject(id)) {
        const { saveBrowserMembers } = await import("./demo/members");
        saveBrowserMembers(userId, selected, project.version);
        setEditor(null);
        return;
      }
      let latest = await utils.client.project.get.query({ projectId: id });
      const initial = new Set(currentMemberIds);
      for (const member of latest.members) {
        if (
          !initial.has(member.userId) ||
          selected.includes(member.userId) ||
          member.role === "owner"
        )
          continue;
        await removeMember.mutateAsync({
          projectId: id,
          memberId: member.id,
          expectedProjectVersion: latest.project.version,
        });
        latest = await utils.client.project.get.query({ projectId: id });
      }
      for (const uid of selected) {
        if (initial.has(uid) || latest.members.some(m => m.userId === uid))
          continue;
        await addMember.mutateAsync({
          projectId: id,
          userId: uid,
          role: "fde",
          canViewConfidential: false,
          expectedProjectVersion: latest.project.version,
        });
        latest = await utils.client.project.get.query({ projectId: id });
      }
      setEditor(null);
    });
  }
  const pickerProps = {
    projectId: id,
    ownerId: shown.ownerId,
    baseOwnerId: project.ownerUserId,
    allPeople,
    selected,
    currentMemberIds,
    busy,
    loadError: people.isError,
    reload: () => void people.refetch(),
    chooseOwner,
    saveMembers,
    toggleMember: (uid: number) =>
      setSelected(prev =>
        prev.includes(uid) ? prev.filter(n => n !== uid) : [...prev, uid]
      ),
  };
  const stageNames =
    project.businessType === "opportunity" && !isBrowserProject(id)
      ? (stages.data ?? []).map(stage => stage.name)
      : fusionStages;
  return (
    <div
      role="row"
      className="p5-project-list-row p18-project-list-row fusion-project-row"
      tabIndex={0}
      aria-label={"查看项目 " + rowName}
      onClick={event => {
        if (
          !(event.target as Element).closest(
            "select,button,a,input,[role=dialog]"
          )
        )
          navigate("/projects/" + id);
      }}
      onKeyDown={event => {
        if (
          event.target === event.currentTarget &&
          ["Enter", " "].includes(event.key)
        ) {
          event.preventDefault();
          navigate("/projects/" + id);
        }
      }}
    >
      <div className="p5-project-name" role="cell">
        <strong title={project.code + " · " + rowName}>{rowName}</strong>
        <span>{detail.customerName || "未关联客户"}</span>
      </div>
      <div className="p5-project-stage" role="cell">
        {abilities.canEdit ? (
          <select
            className="p18-project-stage-select"
            aria-label={"当前阶段 " + rowName}
            disabled={busy || (!isBrowserProject(id) && !stages.data)}
            value={shown.stage}
            onChange={e => selectStage(e.target.value)}
          >
            {!stageNames.includes(shown.stage) && (
              <option value={shown.stage}>{shown.stage} · 请选择</option>
            )}
            {stageNames.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        ) : (
          <span>{shown.stage}</span>
        )}
        <span
          className={"p2-status " + statusClass + " p18-project-status-control"}
        >
          <i className="p2-status-point" />
          {abilities.canManage ? (
            <select
              className="p18-project-status-select"
              disabled={busy}
              aria-label={"项目状态 " + rowName}
              value={shown.status}
              onChange={e => selectStatus(e.target.value)}
            >
              {[...new Set(["进行中", "受阻", "已结项", shown.status])].map(
                s => (
                  <option key={s}>{s}</option>
                )
              )}
            </select>
          ) : (
            shown.status
          )}
        </span>
      </div>
      <div role="cell" className="p5-project-owner merge-project-owner-cell">
        {abilities.canManage ? (
          <PeoplePicker
            kind="owner"
            open={editor === "owner"}
            onOpenChange={open => toggleEditor("owner", open)}
            {...pickerProps}
          >
            <button
              type="button"
              className="merge-project-owner-trigger"
              aria-label={"更换项目负责人 " + rowName}
            >
              <Person userId={shown.ownerId} name={shown.ownerName} />
              <ChevronDown size={12} />
            </button>
          </PeoplePicker>
        ) : (
          <Person userId={shown.ownerId} name={shown.ownerName} />
        )}
      </div>
      <div role="cell" className="merge-project-members-cell">
        <div className="merge-project-member-names">
          {abilities.canManage ? (
            <PeoplePicker
              kind="members"
              open={editor === "members"}
              onOpenChange={open => toggleEditor("members", open)}
              {...pickerProps}
            >
              <button
                type="button"
                className="merge-project-member-trigger fusion-member-trigger"
                aria-label={"编辑项目成员 " + rowName}
              >
                {team.length
                  ? team.map(m => (
                      <span key={m.id} className="merge-project-member-label">
                        <Person userId={m.userId} name={personLabel(m)} />
                      </span>
                    ))
                  : "添加成员"}
              </button>
            </PeoplePicker>
          ) : team.length ? (
            team.map(m => (
              <span className="merge-project-member-label" key={m.id}>
                <Person userId={m.userId} name={personLabel(m)} />
              </span>
            ))
          ) : (
            "—"
          )}
        </div>
      </div>
    </div>
  );
}

function Person({ userId, name }: { userId: number; name: string }) {
  const colors = ["blue", "rose", "violet", "amber", "teal"];
  return (
    <>
      <span
        className={
          "p3-avatar small " + colors[Math.abs(userId - 1) % colors.length]
        }
      >
        {Array.from(name)[0]}
      </span>
      <span className="merge-person-name">{name}</span>
    </>
  );
}

type PickerProps = {
  kind: "owner" | "members";
  children: React.ReactElement;
  projectId: number;
  ownerId: number;
  baseOwnerId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selected: number[];
  currentMemberIds: number[];
  allPeople: [number, string][];
  busy: boolean;
  loadError: boolean;
  reload: () => void;
  chooseOwner: (uid: number, name: string) => Promise<void>;
  toggleMember: (uid: number) => void;
  saveMembers: () => void;
};
function PeoplePicker({
  kind,
  children,
  projectId,
  ownerId,
  baseOwnerId,
  open,
  onOpenChange,
  selected,
  currentMemberIds,
  allPeople,
  busy,
  loadError,
  reload,
  chooseOwner,
  toggleMember,
  saveMembers,
}: PickerProps) {
  const owner = kind === "owner";
  return (
    <Popover.Root open={open} onOpenChange={open => onOpenChange(open)}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={8}
          collisionPadding={16}
          className="fusion-people-popover merge-project-people-popover"
          aria-label={owner ? "选择项目负责人" : "调整项目成员"}
        >
          <div className="merge-people-picker-heading">
            <strong>{owner ? "选择项目负责人" : "调整项目成员"}</strong>
            <span>
              {owner
                ? "单选，选择后确认更换"
                : `已选 ${selected.length} 人 · 可多选`}
            </span>
          </div>
          <div
            className="merge-people-options"
            role={owner ? "radiogroup" : "group"}
          >
            {allPeople.map(([uid, name]) => (
              <label className="merge-people-option" key={uid}>
                <input
                  type={owner ? "radio" : "checkbox"}
                  name={kind + projectId}
                  aria-label={
                    (owner ? "设置项目负责人为 " : "项目成员 ") + name
                  }
                  checked={owner ? uid === ownerId : selected.includes(uid)}
                  disabled={
                    busy || (!owner && (uid === ownerId || uid === baseOwnerId))
                  }
                  onChange={() =>
                    owner ? void chooseOwner(uid, name) : toggleMember(uid)
                  }
                />
                <Person userId={uid} name={name} />
                {uid === ownerId && <small>负责人</small>}
              </label>
            ))}
          </div>
          {loadError && (
            <p role="alert">
              成员列表加载失败。
              <button onClick={() => reload()}>重试</button>
            </p>
          )}
          <div className="merge-people-picker-footer">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              取消
            </Button>
            {!owner && (
              <Button
                size="sm"
                disabled={
                  busy ||
                  (selected.length === currentMemberIds.length &&
                    selected.every(uid => currentMemberIds.includes(uid)))
                }
                onClick={saveMembers}
              >
                确认
              </Button>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
