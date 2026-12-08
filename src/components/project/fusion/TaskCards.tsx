import { useTaskTitles, TaskTitleCancelled } from "./useTaskTitles";
import { planDatesError } from "../../../../domain/project/planDates";
import { TaskRequirementEditor } from "./TaskRequirementEditor";
import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import {
  memberName,
  statuses,
  statusText,
  taskPeople,
  type Model,
  type Task,
  type Status,
} from "./PlanModel";

export function TaskCards({
  tasks,
  model,
  editable = false,
  focusTask,
}: {
  tasks: Task[];
  model: Model;
  editable?: boolean;
  focusTask?: number;
}) {
  if (!tasks.length) return <p className="fp-empty p15-no-tasks">暂无任务</p>;
  return (
    <div className="fp-tasks p15-task-list">
      <div
        className="fp-task-grid fp-task-head p15-task-grid p15-task-head"
        aria-hidden="true"
      >
        {["任务", "成员", "状态", "计划时间", "备注"].map(label => (
          <span key={label}>{label}</span>
        ))}
      </div>
      {tasks.map(task => (
        <TaskCard
          key={task.id}
          task={task}
          model={model}
          editable={editable}
          focused={focusTask === task.id}
        />
      ))}
    </div>
  );
}
type Field = "title" | "notes" | "people" | "status" | "date";
function TaskCard({
  task,
  model,
  editable,
  focused,
}: {
  task: Task;
  model: Model;
  editable: boolean;
  focused: boolean;
}) {
  const [field, setField] = useState<Field | null>(null);
  const [draft, setDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [status, setStatus] = useState<Status>("not_started");
  const [owner, setOwner] = useState<number | null>(null);
  const [collabs, setCollabs] = useState<number[]>([]);
  const peopleVersion = useRef({ expectedVersion: task.version, expectedProjectVersion: model.projectVersion });
  const { user } = useAuth();
  const notify = useNotify();
  const confirm = useConfirm();
  const titles = useTaskTitles(model.projectId);
  const mutationOptions = {
    trpc: { context: { fusionProjectId: model.projectId } },
  };
  const update = trpc.projectPlan.updateItem.useMutation(mutationOptions);
  const assign = trpc.projectPlan.assignTask.useMutation(mutationOptions);
  const changeStatus =
    trpc.projectPlan.changeTaskStatus.useMutation(mutationOptions);
  const dateVersion = useRef({ expectedVersion: task.version, expectedProjectVersion: model.projectVersion });
  const cancel = useRef(false);
  const inFlight = useRef(false);
  const titleApproval = useRef<string | undefined>(undefined);
  const canEdit = editable && model.canWrite && model.planEnabled;
  const canStatus =
    canEdit && (model.canManage || user?.id === task.ownerUserId);
  const canField = (next: Field) =>
    canEdit && (next === "status" ? canStatus : next === "people" ? model.canManage : true);
  function open(next: Field) {
    if (!canField(next) || model.busy || inFlight.current) return;
    cancel.current = false;
    if (next === "date") dateVersion.current = { expectedVersion: task.version, expectedProjectVersion: model.projectVersion };
    setDraft(
      next === "notes"
        ? (task.notes ?? "")
        : next === "status"
          ? (task.blockerNote ?? "")
          : task.title
    );
    peopleVersion.current = { expectedVersion: task.version, expectedProjectVersion: model.projectVersion };
    setOwner(task.ownerUserId);
    setCollabs((task.collaborators ?? []).map(person => person.userId));
    setStart(task.plannedStartDate ?? "");
    setEnd(task.plannedEndDate ?? "");
    setStatus(
      task.status in statuses ? (task.status as Status) : "not_started"
    );
    setField(next);
  }
  const ids = {
    expectedVersion: task.version,
    expectedProjectVersion: model.projectVersion,
  };
  async function save(nextStatus = status) {
    if (cancel.current || inFlight.current || !field || !canField(field))
      return;
    let apply: (() => Promise<unknown>) | null = null;
    if (field === "date") {
      const dateError = planDatesError(start || null, end || null);
      if (dateError) {
        notify.error("计划时间未保存", dateError);
        return;
      }
      if (
        start !== (task.plannedStartDate ?? "") ||
        end !== (task.plannedEndDate ?? "")
      )
        apply = () =>
          update.mutateAsync({
            itemId: task.id,
            ...dateVersion.current,
            plannedStartDate: start || null,
            plannedEndDate: end || null,
          });
    } else if (field === "people") {
      const next = [...new Set(collabs)].sort((a, b) => a - b);
      const previous = (task.collaborators ?? []).map(person => person.userId).sort((a, b) => a - b);
      if (owner !== task.ownerUserId || next.join() !== previous.join())
        apply = () => assign.mutateAsync({
          taskId: task.id, ...peopleVersion.current, ownerUserId: owner, collaboratorIds: next,
        });
    } else if (field === "status") {
      if (nextStatus === "blocked" && !draft.trim()) {
        notify.error("请填写受阻原因");
        return;
      }
      if (
        nextStatus !== task.status ||
        (nextStatus === "blocked" && draft !== task.blockerNote)
      )
        apply = () =>
          changeStatus.mutateAsync({
            taskId: task.id,
            ...ids,
            status: nextStatus,
            blockerNote: nextStatus === "blocked" ? draft.trim() : null,
          });
    } else if (field === "title") {
      if (!draft.trim()) {
        notify.error("任务名称不能为空");
        return;
      }
      if (draft.trim() !== task.title)
        apply = async () => {
          return update.mutateAsync({ itemId: task.id, ...ids, title: draft.trim(), duplicateTitleConfirmation: titleApproval.current });
        };
    } else if (draft.trim() !== (task.notes ?? ""))
      apply = () =>
        update.mutateAsync({
          itemId: task.id,
          ...ids,
          notes: draft.trim() || null,
        });
    if (!apply) {
      setField(null);
      return;
    }
    inFlight.current = true;
    if (field === "title") setSavingName(true);
    try {
      if (field === "title") titleApproval.current = await titles.approve(draft, task.id);
      const saved = await model.run(apply, "已保存", field === "date" ? "排期保存未确认，请核对最新日期" : "操作未完成");
      // Close stale date drafts after recovery; reopening captures the fetched versions.
      if (saved || field === "date") setField(null);
    } catch (error) {
      if (!(error instanceof TaskTitleCancelled))
        notify.error("名称未保存", error instanceof Error ? error.message : "请重试");
    } finally {
      inFlight.current = false;
      setSavingName(false);
    }
  }
  async function remove() {
    if (!canEdit || model.busy) return;
    if (
      await confirm({
        title: "删除这项任务？",
        description: <span className="fp-delete-name">{task.title}</span>,
        details: "此操作仅影响当前浏览器中的项目视图。",
        tone: "danger",
        confirmLabel: "删除任务",
      })
    ) {
      try {
        model.setLocal(old => ({
          ...old,
          hiddenTasks: [...new Set([...old.hiddenTasks, task.id])],
        }));
      } catch {
        return;
      }
      notify.success("已从当前浏览器移除");
    }
  }

  const people = taskPeople(task, model);
  const primary = people.find(person => person.role === "主负责人");
  const collaborators = people.filter(person => person.role === "协作");
  const kind =
    task.status === "blocked"
      ? "blocked"
      : task.status === "in_progress"
        ? "active"
        : task.status === "done"
          ? "done"
          : "neutral";
  function cell(
    key: Field,
    label: string,
    display: React.ReactNode,
    editor: React.ReactNode,
    valueClass: string
  ) {
    const showing = field === key;
    const popover = key === "date" || key === "people";
    const canChange = canField(key);
    const css =
      key === "title"
        ? "p15-task-title-cell"
        : "p15-task-cell" + (key === "notes" ? " p32-task-note" : "");
    return (
      <div
        className={"fp-task-cell " + css}
        data-label={label}
        onBlur={event => {
          if (showing && !event.currentTarget.contains(event.relatedTarget))
            void save();
        }}
        onKeyDown={event => {
          if (!showing || event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && !model.busy && !inFlight.current) {
            event.stopPropagation();
            cancel.current = true;
            setField(null);
          }
          if (key === "title" && event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void save();
          }
        }}
      >
        {(!showing || popover) &&
          (canChange ? (
            <button
              type="button"
              className={"fp-cell-button " + valueClass}
              aria-label={"编辑" + label + "：" + task.title}
              aria-expanded={popover ? showing : undefined}
              onClick={() => (showing ? void save() : open(key))}
            >
              {display}
            </button>
          ) : (
            <div className={valueClass + " is-readonly"}>{display}</div>
          ))}
        {showing && editor}
      </div>
    );
  }
  return (
    <article
      data-task-id={editable ? task.id : undefined}
      data-task-navigation-target={focused || undefined}
      tabIndex={focused ? -1 : undefined}
      className={
        "fp-task fp-task-grid p15-task-card p15-task-grid" +
        (focused ? " fp-focused" : "")
      }
    >
      {canEdit && (
        <button
          type="button"
          className="fp-remove p15-card-remove"
          aria-label={"删除任务 " + task.title}
          title="删除任务"
          disabled={model.busy}
          onClick={() => void remove()}
        >
          ×
        </button>
      )}
      {cell(
        "title",
        "任务",
        task.title,
        <textarea
          className="p15-inline-title-input"
          autoFocus
          aria-label="任务名称"
          readOnly={savingName || model.busy}
          aria-busy={savingName || model.busy}
          value={draft}
          maxLength={200}
          onChange={e => setDraft(e.target.value)}
        />,
        "p15-inline-title"
      )}
      {cell(
        "people",
        "成员",
        <>
          <span>
            {primary?.name ?? "待分配"} <small>主负责人</small>
          </span>
          {collaborators.length > 0 && (
            <span>
              {collaborators.map(p => p.name).join("、")} <small>协作</small>
            </span>
          )}
        </>,
        <div className="p15-popover" role="group" aria-label="选择任务成员">
          <label className="p15-popover-field">
            <span>主负责人</span>
            <select
              className="p1-select"
              autoFocus
              disabled={!model.canManage || model.busy}
              value={owner ?? ""}
              onChange={e => {
                const nextOwner = Number(e.target.value) || null;
                if (nextOwner && collabs.includes(nextOwner)) {
                  setCollabs(ids => ids.filter(id => id !== nextOwner));
                  notify.info("已将该成员从协作人调整为主负责人");
                }
                setOwner(nextOwner);
              }}
            >
              <option value="">待分配</option>
              {owner !== null && !model.members.some(m => m.userId === owner) && (
                <option value={owner} disabled>{task.ownerName ?? "原负责人"}（已离开项目，请重新选择）</option>
              )}
              {model.members.map(m => (
                <option key={m.userId} value={m.userId}>
                  {memberName(m)}
                </option>
              ))}
            </select>
          </label>
          <span className="p15-popover-label">协作人</span>
          <div className="p15-collaborator-options">
            {(task.collaborators ?? []).filter(person =>
              person.userId !== owner && !model.members.some(member => member.userId === person.userId)
            ).map(person => (
              <label key={person.userId}>
                <input type="checkbox" checked={collabs.includes(person.userId)}
                  disabled={model.busy}
                  onChange={event => {
                    if (event.target.checked) notify.info("已离开项目的成员只能移除；取消编辑可保留原分工。");
                    else setCollabs(ids => ids.filter(id => id !== person.userId));
                  }} />
                {person.displayName || person.username}（已离开项目，可移除）
              </label>
            ))}
            {model.members
              .filter(m => m.userId !== owner)
              .map(m => (
                <label key={m.userId}>
                  <input
                    type="checkbox"
                    checked={collabs.includes(m.userId)}
                    disabled={model.busy}
                    onChange={e =>
                      setCollabs(list =>
                        e.target.checked
                          ? [...list, m.userId]
                          : list.filter(id => id !== m.userId)
                      )
                    }
                  />
                  {memberName(m)}
                </label>
              ))}
          </div>
        </div>,
        "p15-members-value p15-edit-value"
      )}
      {cell(
        "status",
        "状态",
        <span className={"p2-status " + kind}>
          <span className="p2-status-point" />
          {statusText(task.status)}
        </span>,
        <div>
          <select
            className="p1-select p15-status-select"
            autoFocus
            aria-label="任务状态"
            value={status}
            onChange={e => {
              const next = e.target.value as Status;
              setStatus(next);
              if (next !== "blocked") void save(next);
            }}
          >
            {Object.entries(statuses).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {status === "blocked" && (
            <input
              className="fp-blocker"
              autoFocus
              placeholder="受阻原因"
              maxLength={5000}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  void save();
              }}
            />
          )}
        </div>,
        "p15-edit-value"
      )}
      {cell(
        "date",
        "计划时间",
        planDatesError(task.plannedStartDate, task.plannedEndDate) ? (
          <span className="p15-date-error" title={planDatesError(task.plannedStartDate, task.plannedEndDate)!}>历史排期异常，请重新设置</span>
        ) : task.plannedStartDate || task.plannedEndDate ? (
          <>
            <span>{task.plannedStartDate || "待安排"}</span>
            <span>— {task.plannedEndDate || "待安排"}</span>
          </>
        ) : (
          <span className="p15-empty-date">
            {canEdit ? "设置计划时间" : "待安排"}
          </span>
        ),
        <div
          className="p15-popover p15-date-popover"
          role="group"
          aria-label="选择计划时间"
        >
          <label className="p15-popover-field">
            <span>计划开始</span>
            <input
              autoFocus
              type="date"
              aria-label="计划开始日期"
              disabled={model.busy}
              value={start}
              onChange={e => setStart(e.target.value)}
            />
          </label>
          <label className="p15-popover-field">
            <span>计划结束</span>
            <input
              type="date"
              min={start || undefined}
              aria-label="计划结束日期"
              disabled={model.busy}
              value={end}
              onChange={e => setEnd(e.target.value)}
            />
          </label>
          {planDatesError(start || null, end || null) && (
            <p className="p15-date-error" role="alert">
              {planDatesError(start || null, end || null)}
            </p>
          )}
        </div>,
        "p15-dates-value p15-edit-value"
      )}
      {cell(
        "notes",
        "备注",
        task.notes || (
          <span className="p24-text-placeholder">
            {canEdit ? "点击填写备注" : "—"}
          </span>
        ),
        <textarea
          className="p24-text-input"
          autoFocus
          aria-label="任务备注"
          value={draft}
          maxLength={5000}
          onChange={e => setDraft(e.target.value)}
        />,
        "p24-text-value"
      )}
      {titles.confirmation}
      {canEdit && <TaskRequirementEditor task={task} projectId={model.projectId} requirements={model.reqs}
        canManage={model.canManage} disabled={model.busy} onSaved={model.refresh} />}
    </article>
  );
}
