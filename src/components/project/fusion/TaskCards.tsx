import { useTaskTitles, TaskTitleCancelled } from "./useTaskTitles";
import { DeleteTaskButton } from "./DeleteTaskButton";
import { planDatesError } from "../../../../domain/project/planDates";
import { TaskRequirementEditor } from "./TaskRequirementEditor";
import { isBrowserProject } from "./demo/enabled";
import { useTaskRequirementRepair } from "@/features/project/requirements/useTaskRequirementRepair";
import { useTaskOrder } from "@/features/project/requirements/useTaskOrder";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { TaskStatusNotesCell } from "./TaskStatusNotesCell";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useNotify } from "@/components/common/AppNotifications";
import {
  memberName,
  taskPeople,
  type Model,
  type Task,
} from "./PlanModel";

export function TaskCards({
  tasks,
  requirementId,
  model,
  editable = false,
  focusTask,
  newTaskId,
  onNewTaskHandled,
}: {
  tasks: Task[];
  requirementId?: number;
  model: Model;
  editable?: boolean;
  focusTask?: number;
  newTaskId?: number;
  onNewTaskHandled?: () => void;
}) {
  const { rows, start } = useTaskOrder(model, tasks, requirementId);
  if (!tasks.length) return <p className="fp-empty p15-no-tasks">暂无任务</p>;
  return (
    <div className="fp-tasks p15-task-list" onPointerDown={editable && requirementId ? start : undefined}>
      <div
        className="fp-task-grid fp-task-head p15-task-grid p15-task-head"
        aria-hidden="true"
      >
        {["任务", "成员", "状态", "计划时间", "备注"].map(label => (
          <span key={label}>{label}</span>
        ))}
      </div>
      {rows.map(task => (
        <TaskCard
          key={task.id}
          task={task}
          model={model}
          editable={editable}
          focused={focusTask === task.id}
          onAutoEdit={task.id === newTaskId ? onNewTaskHandled : undefined}
        />
      ))}
    </div>
  );
}
type Field = "title" | "people" | "date";

function titleEditor(title: string, version: number, projectVersion: number, draft = title) {
  return { initialTitle: title, expectedVersion: version, expectedProjectVersion: projectVersion, draft, conflict: false };
}

function TaskCard({
  task,
  model,
  editable,
  focused,
  onAutoEdit,
}: {
  task: Task;
  model: Model;
  editable: boolean;
  focused: boolean;
  onAutoEdit?: () => void;
}) {
  const [field, setField] = useState<Field | null>(null);
  const [titleEdit, setTitleEdit] = useState(() =>
    titleEditor(task.title, task.version, model.projectVersion)
  );
  const { draft } = titleEdit;
  const [savingName, setSavingName] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [owner, setOwner] = useState<number | null>(null);
  const [collabs, setCollabs] = useState<number[]>([]);
  const peopleVersion = useRef({ expectedVersion: task.version, expectedProjectVersion: model.projectVersion });
  const { user } = useAuth();
  const notify = useNotify();
  const titles = useTaskTitles(model.projectId);
  const mutationOptions = {
    trpc: { context: { fusionProjectId: model.projectId } },
  };
  const update = trpc.projectPlan.updateItem.useMutation(mutationOptions);
  const assign = trpc.projectPlan.assignTask.useMutation(mutationOptions);
  const dateVersion = useRef({ expectedVersion: task.version, expectedProjectVersion: model.projectVersion });
  const cancel = useRef(false);
  const inFlight = useRef(false);
  const canEdit = editable && model.canWrite && model.planEnabled;
  const { cardRef, needsRepair } = useTaskRequirementRepair(
    task,
    canEdit && model.canManage && !isBrowserProject(model.projectId)
  );
  const canStatus =
    canEdit && (model.canManage || user?.id === task.ownerUserId);
  const canField = (next: Field) =>
    canEdit && (next === "people" ? model.canManage : true);
  const titleInput = useRef<HTMLTextAreaElement>(null);
  // A background refresh can replace the props while this same row is open.
  // Only entering edit mode (or explicitly reviewing a conflict) sets the base.
  const beginTitle = useCallback((value = task.title) => {
    cancel.current = false;
    setTitleEdit(titleEditor(task.title, task.version, model.projectVersion, value));
    setField("title");
  }, [task.title, task.version, model.projectVersion]);

  // Consume the receipt once. A navigation highlight or a later refresh
  // must not reopen an editor or steal focus from another task.
  useLayoutEffect(() => {
    if (!onAutoEdit || model.busy) return;
    if (canEdit && task.title === "新任务" && !field) {
      // Wait until the newly refreshed row has mounted. Cancel on a stale
      // receipt, loss of edit access, or a switch to another field.
      const active = document.activeElement;
      const frame = requestAnimationFrame(() => {
        if (document.activeElement !== active && document.activeElement !== document.body) {
          onAutoEdit();
          return;
        }
        beginTitle();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (canEdit && field === "title" && draft === "新任务") {
      titleInput.current?.focus();
      titleInput.current?.select();
    }
    onAutoEdit();
  }, [onAutoEdit, model.busy, canEdit, field, task.title, draft, beginTitle]);

  function open(next: Field) {
    if (!canField(next) || model.busy || inFlight.current) return;
    if (field === "title" && titleEdit.conflict) return;
    if (next === "title") return beginTitle();
    cancel.current = false;
    if (next === "date") dateVersion.current = { expectedVersion: task.version, expectedProjectVersion: model.projectVersion };
    peopleVersion.current = { expectedVersion: task.version, expectedProjectVersion: model.projectVersion };
    setOwner(task.ownerUserId);
    setCollabs((task.collaborators ?? []).map(person => person.userId));
    setStart(task.plannedStartDate ?? "");
    setEnd(task.plannedEndDate ?? "");
    setField(next);
  }
  async function save() {
    if (cancel.current || inFlight.current || !field || !canField(field))
      return;
    let apply: (() => Promise<unknown>) | null = null;
    let duplicateTitleConfirmation: string | undefined;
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
    } else if (field === "title") {
      const title = draft.trim();
      if (title === titleEdit.initialTitle.trim()) {
        setField(null);
        return;
      }
      if (titleEdit.conflict) return;
      if (!title) {
        notify.error("任务名称不能为空");
        return;
      }
      const { expectedVersion, expectedProjectVersion } = titleEdit;
      apply = () => update.mutateAsync(
        { itemId: task.id, title, expectedVersion, expectedProjectVersion, duplicateTitleConfirmation },
        {
          onError(error) {
            if (error.data?.code === "CONFLICT")
              setTitleEdit(previous => ({ ...previous, conflict: true }));
          },
        }
      );
    }
    if (!apply) {
      setField(null);
      return;
    }
    inFlight.current = true;
    if (field === "title") setSavingName(true);
    try {
      if (field === "title") duplicateTitleConfirmation = await titles.approve(draft, task.id);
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
  const people = taskPeople(task, model);
  const primary = people.find(person => person.role === "主负责人");
  const collaborators = people.filter(person => person.role === "协作");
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
        : "p15-task-cell";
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
          if (key === "title" && event.target === titleInput.current && event.key === "Enter" && !event.shiftKey) {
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
              disabled={model.sorting || model.versionMissing}
              aria-expanded={popover ? showing : undefined}
              onClick={() => (showing ? void save() : open(key))}
            >
              {display}
            </button>
          ) : (
            <div className={valueClass + " is-readonly"}>{display}</div>
          ))}
        {showing && editor}
        {showing && key === "title" && titleEdit.conflict && (
          <div className="break-words text-xs text-amber-800">
            <p role="alert">任务或项目已更新，草稿已保留。当前名称：{task.title}</p>
            <button
              type="button"
              className="underline"
              disabled={savingName || model.busy || !canEdit}
              onClick={() => {
                beginTitle(draft);
                titleInput.current?.focus();
              }}
            >
              核对后继续编辑
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <article
      ref={cardRef}
      data-task-id={editable ? task.id : undefined}
      data-task-navigation-target={focused || undefined}
      tabIndex={focused ? -1 : undefined}
      className={
        "fp-task fp-task-grid p15-task-card p15-task-grid" +
        (focused ? " fp-focused" : "")
      }
    >
      {canEdit && model.canManage && model.memoryWrite && <DeleteTaskButton task={task} model={model} />}
      {cell(
        "title",
        "任务",
        task.title,
        <textarea
          className="p15-inline-title-input"
          autoFocus
          ref={titleInput}
          aria-label="任务名称"
          // A two-row placeholder would shrink on blur and move the next
          // card's date button between pointer down and click.
          rows={titleEdit.initialTitle === "新任务" && draft === titleEdit.initialTitle ? 1 : undefined}
          readOnly={savingName || model.busy}
          aria-busy={savingName || model.busy}
          value={draft}
          maxLength={200}
          onChange={e => setTitleEdit({ ...titleEdit, draft: e.target.value })}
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
      <TaskStatusNotesCell task={task} model={model} field="status" editable={canStatus} />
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
      <TaskStatusNotesCell task={task} model={model} field="notes" editable={canEdit} />
      {titles.confirmation}
      {canEdit && needsRepair && (
        <TaskRequirementEditor
          task={task}
          projectId={model.projectId}
          requirements={model.reqs}
          canManage={model.canManage}
          disabled={model.busy}
          onSaved={model.refresh}
        />
      )}
    </article>
  );
}
