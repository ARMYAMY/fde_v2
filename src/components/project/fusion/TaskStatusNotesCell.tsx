import { useRef, useState } from "react";
import { trpc } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { statuses, statusText, type Model, type Status, type Task } from "./PlanModel";

/** Field-local drafts survive refetches and edits in other columns. */
export function TaskStatusNotesCell({ task, model, field, editable }: {
  task: Task; model: Model; field: "status" | "notes"; editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<Status>("not_started");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const snapshot = useRef({ task, projectVersion: model.projectVersion });
  const locked = useRef(false);
  const cancelled = useRef(false);
  const utils = trpc.useUtils();
  const notify = useNotify();
  const options = { trpc: { context: { fusionProjectId: model.projectId } } };
  const update = trpc.projectPlan.updateItem.useMutation(options);
  const change = trpc.projectPlan.changeTaskStatus.useMutation(options);
  const label = field === "notes" ? "备注" : "状态";
  const text = draft.trim();
  const oversized = text.length > 5000;
  const saved = field === "notes" ? task.notes || "—"
    : statusText(task.status) + (task.status === "blocked" ? `：${task.blockerNote ?? ""}` : "");

  function open() {
    if (!editable || model.busy) return;
    snapshot.current = { task, projectVersion: model.projectVersion };
    cancelled.current = false;
    setDraft(field === "notes" ? task.notes ?? "" : task.blockerNote ?? "");
    setStatus(task.status in statuses ? task.status as Status : "not_started");
    setError("");
    setEditing(true);
  }
  async function read() {
    const plan = await utils.projectPlan.list.fetch(
      { projectId: model.projectId }, { staleTime: 0, retry: false }
    );
    const current = [...plan.phases.flatMap(p => p.tasks), ...plan.unassignedTasks]
      .find(row => row.id === task.id);
    if (!current) throw new Error("任务已删除或不可访问，草稿已保留");
    return current;
  }
  async function save(nextStatus = status, retry = false) {
    if (!editing || cancelled.current || locked.current || model.busy) return;
    if (!editable) { setError("当前无保存权限，草稿已保留"); return; }
    if (oversized) { setError("最多 5000 字，完整草稿已保留，请缩短后重试"); return; }
    if (field === "status" && nextStatus === "blocked" && !text) {
      setError("请填写受阻原因，纯空白内容不能保存"); return;
    }
    locked.current = true;
    setPending(true);
    setError("");
    try {
      await model.run(async () => {
        try {
          if (retry) {
            const current = await read();
            const detail = await utils.project.get.fetch(
              { projectId: model.projectId }, { staleTime: 0, retry: false }
            );
            snapshot.current = { task: current, projectVersion: detail.project.version };
          }
          const base = snapshot.current;
          const notes = text || null;
          const blockerNote = nextStatus === "blocked" ? text : null;
          const matches = (row: Task) => field === "notes"
            ? (row.notes ?? null) === notes
            : row.status === nextStatus && (row.blockerNote ?? null) === blockerNote;
          if (matches(base.task)) {
            if (retry) {
              await model.refresh();
              notify.success("回读确认当前值已保存");
            }
            setEditing(false);
            return;
          }
          const ids = { expectedVersion: base.task.version, expectedProjectVersion: base.projectVersion };
          let recovered = false;
          try {
            if (field === "notes") await update.mutateAsync({ itemId: task.id, ...ids, notes });
            else await change.mutateAsync({ taskId: task.id, ...ids, status: nextStatus, blockerNote });
          } catch (failure) {
            const code = (failure as { data?: { code?: string } })?.data?.code;
            // A definite validation/access/conflict rejection is never inferred as success.
            if (code && ["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT"].includes(code)) {
              const reason = code === "CONFLICT" ? "记录已被更新，请核对已保存值后按最新版本重试"
                : code === "FORBIDDEN" || code === "UNAUTHORIZED" ? "当前无保存权限"
                : failure instanceof Error ? failure.message : "保存被拒绝";
              throw new Error(reason + "；草稿已保留");
            }
            const current = await read().catch(() => null);
            if (!current || current.version !== base.task.version + 1 || !matches(current))
              throw new Error("未能确认保存结果，草稿已保留，请核对后重试");
            recovered = true;
          }
          // A committed write and a failed refresh must not be reported as a failed write.
          try {
            const current = await read();
            if (!matches(current)) {
              setError("回读值已变化，请核对已保存值；草稿已保留");
              return;
            }
            await model.refresh();
          }
          catch {
            setError("保存已提交，但刷新失败；草稿保留，请回读核对后再操作");
            return;
          }
          setEditing(false);
          notify.success(recovered ? "回读确认当前值已保存" : "已保存");
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : "保存失败，草稿已保留";
          setError(message);
          await model.refresh().catch(() => undefined);
          notify.error(label + "未保存或待确认", message);
        }
      }, null);
    } finally { locked.current = false; setPending(false); }
  }
  return <div className={"fp-task-cell p15-task-cell min-w-0 " + (field === "notes" ? "p32-task-note" : "")}
    data-label={label}
    onBlur={event => {
      if (editing && !error && !event.currentTarget.contains(event.relatedTarget)) void save();
    }}
    onKeyDown={event => {
      if (event.key === "Escape" && !pending && !event.nativeEvent.isComposing) {
        event.stopPropagation(); cancelled.current = true; setEditing(false);
      }
    }}>
    {!editing ? editable ? <button type="button"
      className={field === "notes" ? "fp-cell-button p24-text-value" : "fp-cell-button p15-edit-value"}
      aria-label={"编辑" + label + "：" + task.title} onClick={open}>
      {field === "notes" ? task.notes || <span className="p24-text-placeholder">点击填写备注</span>
        : <span className={"p2-status " + (task.status === "blocked" ? "blocked" : task.status === "done" ? "done" : task.status === "in_progress" ? "active" : "neutral")}>
          <span className="p2-status-point" />{statusText(task.status)}</span>}
    </button> : <div className="p24-text-value is-readonly">{field === "notes" ? saved : statusText(task.status)}</div> : <div className="min-w-0 space-y-1">
      {(error || oversized) && <p className="break-words text-xs text-zinc-500" style={{ overflowWrap: "anywhere" }}>
        已保存：{saved}
      </p>}
      {field === "status" && <select className="p1-select p15-status-select block" autoFocus
        aria-label="任务状态" disabled={pending || !editable} value={status}
        onChange={event => {
          const next = event.target.value as Status; setStatus(next); setError("");
          if (next !== "blocked") void save(next);
        }}>
        {Object.entries(statuses).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select>}
      {(field === "notes" || status === "blocked") && <>
        <textarea className="p24-text-input" autoFocus aria-label={field === "notes" ? "任务备注" : "受阻原因"}
          disabled={pending} value={draft} aria-invalid={oversized || undefined}
          onChange={event => { setDraft(event.target.value); setError(""); }}
          onKeyDown={event => {
            if (field === "status" && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); void save();
            }
          }} />
        {oversized && <p className="text-xs text-red-600">
          {text.length}/5000 字（不计首尾空白），超限，完整草稿已保留
        </p>}
      </>}
      {(pending || error) && <p role={error ? "alert" : "status"} className="break-words text-xs text-zinc-500">
        {pending ? "正在保存并核对…" : error}
      </p>}
      {error && <button type="button" className="text-xs underline" disabled={pending || !editable || oversized}
        onClick={() => void save(status, true)}>核对后按最新版本重试</button>}
    </div>}
    {!editing && field === "status" && task.status === "blocked" && task.blockerNote &&
      <p className="break-words text-xs text-red-600" style={{ overflowWrap: "anywhere" }}>{task.blockerNote}</p>}
  </div>;
}
