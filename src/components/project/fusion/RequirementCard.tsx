import { createBusinessId } from "@/lib/businessId";
import { useRef, useState } from "react";
import {
  REQUIREMENT_STAGES,
  type RequirementStage,
} from "@contracts/requirementStage";
import { ChevronDown, Plus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { DeleteRequirementButton } from "./DeleteRequirementButton";
import { useNotify } from "@/components/common/AppNotifications";
import { TaskCards } from "./TaskCards";
import { stages, stageColors, type Model, type Requirement } from "./PlanModel";
import { PlanEntrance } from "./PlanEntrance";
import type { RequirementTitles } from "./useRequirementTitles";
import { isBrowserProject } from "./demo/enabled";

type StageChange = {
  stage: RequirementStage;
  expectedVersion: number;
  expectedProjectVersion: number;
};

export function RequirementCard({
  req,
  model,
  titles,
  expanded,
  toggle,
  focusTask,
}: {
  req: Requirement;
  model: Model;
  titles?: RequirementTitles;
  expanded: boolean;
  toggle: () => void;
  focusTask?: number;
}) {
  const stage =
    model.groups.find(g => g.rows.some(r => r.id === req.id))?.stage ??
    stages[0];
  const tasks = model.byRequirement.get(req.id) ?? [];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(req.title);
  const [reason, setReason] = useState("");
  const [stageChange, setStageChange] = useState<StageChange | null>(null);
  const [stageReason, setStageReason] = useState("");
  const cancelled = useRef(false);
  const notify = useNotify();
  const mutationOptions = {
    trpc: { context: { fusionProjectId: model.projectId } },
  };
  const update = trpc.requirement.update.useMutation(mutationOptions);
  const createTasks = trpc.projectPlan.createTasks.useMutation(mutationOptions);
  const confirmTask =
    trpc.requirement.confirmAndCreateTask.useMutation(mutationOptions);
  const pendingCreate = useRef<
    { kind: "create"; input: Parameters<typeof createTasks.mutateAsync>[0] } |
    { kind: "confirm"; input: Parameters<typeof confirmTask.mutateAsync>[0] } | null
  >(null);
  const [hasPendingCreate, setHasPendingCreate] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmationNote, setConfirmationNote] = useState("");
  const canRename =
    !!titles &&
    model.canWrite &&
    model.memoryWrite &&
    (req.status === "proposed" || model.canManage);
  const canAdd =
    model.canWrite &&
    model.planEnabled &&
    (["confirmed", "in_progress"].includes(req.status) ||
      (req.status === "proposed" && model.canManage && model.memoryWrite));
  const sample = isBrowserProject(model.projectId);
  const canChangeStage = sample
    ? model.canWrite
    : model.canWrite && model.memoryWrite &&
      (req.status === "proposed" || model.canManage);
  function saveStage(change: StageChange, changeReason?: string) {
    return model.run(
      () => update.mutateAsync({ requirementId: req.id, ...change, changeReason }),
      "需求阶段已保存",
      "需求阶段保存未确认"
    );
  }
  async function changeStage(next: RequirementStage) {
    if (!canChangeStage || model.busy || next === stage) return;
    if (sample) {
      try {
        model.setLocal(s => ({
          ...s,
          stages: { ...s.stages, [req.id]: next },
        }));
        notify.success("阶段已保存到当前浏览器");
      } catch {
        // useProjectLocal reports storage failures.
      }
      return;
    }
    const change = {
      stage: next,
      expectedVersion: req.version,
      expectedProjectVersion: model.projectVersion,
    };
    if (req.status !== "proposed") {
      setStageReason("");
      setStageChange(change);
      return;
    }
    await saveStage(change);
  }
  function startEdit() {
    cancelled.current = false;
    setDraft(req.title);
    setReason("");
    setEditing(true);
  }
  async function rename() {
    if (cancelled.current || model.busy || !titles) return;
    const title = draft.trim();
    if (!title) {
      notify.error("需求名称不能为空");
      return;
    }
    if (req.title.trim() === title) {
      if (await model.run(() => titles.checkUnchanged(req.id, title), null))
        setEditing(false);
      return;
    }
    if (req.status !== "proposed" && !reason.trim()) {
      notify.error("请填写变更原因");
      return;
    }
    if (
      await model.run(() =>
        titles.save(
          title,
          () => update.mutateAsync({
            requirementId: req.id,
            expectedVersion: req.version,
            expectedProjectVersion: model.projectVersion,
            title,
            changeReason: reason.trim() || undefined,
          }),
          req.id
        )
      )
    )
      setEditing(false);
  }
  async function addTask() {
    const phaseId = model.phases.find(p => p.title === stage)?.id;
    const task = { title: "新任务", priority: "medium" as const };
    if (!pendingCreate.current && req.status === "proposed" && !confirming) {
      setConfirming(true);
      return;
    }
    if (
      !pendingCreate.current &&
      req.status === "proposed" &&
      !confirmationNote.trim() &&
      !req.sourceCount
    ) {
      notify.error("请填写需求确认说明");
      return;
    }
    if (
      await model.run(async () => {
        try {
          pendingCreate.current ??=
            req.status === "proposed"
              ? {
                  kind: "confirm",
                  input: {
                    requirementId: req.id,
                    expectedVersion: req.version,
                    expectedProjectVersion: model.projectVersion,
                    confirmationNote: confirmationNote.trim() || null,
                    task: { ...task, phaseId },
                    operationId: createBusinessId(),
                  },
                }
              : {
                  kind: "create",
                  input: {
                    projectId: model.projectId,
                    phaseId,
                    expectedProjectVersion: model.projectVersion,
                    tasks: [{ ...task, requirementIds: [req.id] }],
                    operationId: createBusinessId(),
                  },
                };
          setHasPendingCreate(true);
          const pending = pendingCreate.current;
          if (pending.kind === "confirm")
            await confirmTask.mutateAsync(pending.input);
          else await createTasks.mutateAsync(pending.input);
          pendingCreate.current = null;
        } catch (e) {
          if (
            ["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"].includes(
              (e as { data?: { code?: string } }).data?.code ?? ""
            )
          )
            pendingCreate.current = null;
          throw e;
        } finally {
          setHasPendingCreate(pendingCreate.current !== null);
        }
      }, "已新增任务")
    ) {
      setConfirming(false);
      setConfirmationNote("");
    }
  }
  const notice = titles?.notices[req.id];
  return (
    <article
      id={"fusion-req-" + req.id}
      className="fp-req p15-requirement-card"
    >
      <header className="fp-req-header p15-requirement-header" onClick={toggle}>
        <small className="p1-code p15-requirement-code">{req.code}</small>
        <>
          {editing ? (
            <div
              className="fp-name-editor"
              onClick={e => e.stopPropagation()}
              onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget)) void rename();
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  void rename();
                if (e.key === "Escape") {
                  cancelled.current = true;
                  setEditing(false);
                }
              }}
            >
              <input
                className="p15-inline-title-input"
                aria-label="需求名称"
                autoFocus
                value={draft}
                readOnly={model.busy}
                maxLength={200}
                onChange={e => setDraft(e.target.value)}
              />
              {req.status !== "proposed" && (
                <input
                  aria-label="变更原因"
                  placeholder="变更原因"
                  maxLength={1000}
                  value={reason}
                  readOnly={model.busy}
                  onChange={e => setReason(e.target.value)}
                />
              )}
            </div>
          ) : canRename ? (
            <button
              type="button"
              className="fp-title-button p15-inline-title"
              onClick={e => {
                e.stopPropagation();
                startEdit();
              }}
            >
              {req.title}
            </button>
          ) : (
            <strong className="p15-inline-title is-readonly">
              {req.title}
            </strong>
          )}
        </>
        <select
          aria-label={req.code + " 所属阶段"}
          className="fp-stage-select p30-phase-select"
          value={stage}
          style={{ backgroundColor: stageColors[stages.indexOf(stage)] }}
          disabled={!canChangeStage || model.busy || !!stageChange}
          onClick={e => e.stopPropagation()}
          onChange={e => {
            const next = REQUIREMENT_STAGES.find(s => s === e.target.value);
            if (next) void changeStage(next);
          }}
        >
          {stages.map(s => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button
          className="fp-expand p15-requirement-toggle"
          aria-label={(expanded ? "收起" : "展开") + "需求 " + req.title}
          aria-expanded={expanded}
          type="button"
          onClick={e => {
            e.stopPropagation();
            toggle();
          }}
        >
          <ChevronDown
            size={18}
            style={{ transform: expanded ? "rotate(180deg)" : undefined }}
          />
        </button>
        {model.canManage && model.planEnabled && model.memoryWrite && (
          <DeleteRequirementButton req={req} model={model} />
        )}
      </header>
      {stageChange && canChangeStage && (
        <form
          className="fp-confirm-task px-4"
          onSubmit={async e => {
            e.preventDefault();
            if (!stageReason.trim() || model.busy) return;
            await saveStage(stageChange, stageReason.trim());
            setStageChange(null);
          }}
        >
          <label>
            改为「{stageChange.stage}」的原因
            <input
              aria-label="阶段变更原因"
              autoFocus
              required
              maxLength={1000}
              disabled={model.busy}
              value={stageReason}
              onChange={e => setStageReason(e.target.value)}
            />
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={model.busy || !stageReason.trim()}
          >
            确认修改阶段
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={model.busy}
            onClick={() => setStageChange(null)}
          >
            取消
          </Button>
        </form>
      )}
      {notice && notice.title === (editing ? draft : req.title).trim() && (
        <p role="status" className="mx-3 mb-3 break-words text-xs text-amber-800 sm:mx-[18px]">
          {notice.message}
        </p>
      )}
      {expanded && (
        <PlanEntrance
          className="fp-req-body p15-requirement-body"
          items=".p15-task-card"
        >
          <header className="fp-heading p15-task-toolbar">
            <strong>{tasks.length}项任务</strong>
            {canAdd && (
              <Button
                variant="outline"
                size="sm"
                disabled={model.busy}
                onClick={() => void addTask()}
              >
                <Plus />
                {hasPendingCreate ? "重试新增任务" : "新增任务"}
              </Button>
            )}
          </header>
          {confirming && (
            <form
              className="fp-confirm-task"
              onSubmit={e => {
                e.preventDefault();
                void addTask();
              }}
            >
              <label>
                确认需求后安排首项任务
                <input
                  value={confirmationNote}
                  placeholder="需求确认说明"
                  maxLength={1000}
                  required={!req.sourceCount}
                  onChange={e => setConfirmationNote(e.target.value)}
                />
              </label>
              <Button size="sm" disabled={model.busy}>
                确认并新增任务
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={model.busy}
                onClick={() => setConfirming(false)}
              >
                取消
              </Button>
            </form>
          )}
          <TaskCards
            tasks={tasks}
            model={model}
            editable={model.canWrite}
            focusTask={focusTask}
          />
        </PlanEntrance>
      )}
    </article>
  );
}

export function ReadonlyStageRequirements({
  stage,
  model,
}: {
  stage: string;
  model: Model;
}) {
  const [expanded, setExpanded] = useState<number[]>([]);
  const readonly = { ...model, canWrite: false, canManage: false };
  const rows = model.groups.find(group => group.stage === stage)?.rows ?? [];
  return (
    <div className="p38-stage-requirements">
      {rows.map(req => (
        <RequirementCard
          key={req.id}
          req={req}
          model={readonly}
          expanded={expanded.includes(req.id)}
          toggle={() =>
            setExpanded(previous =>
              previous.includes(req.id)
                ? previous.filter(id => id !== req.id)
                : [...previous, req.id]
            )
          }
        />
      ))}
      {!rows.length && <p className="p15-no-tasks">该阶段暂无需求</p>}
    </div>
  );
}
