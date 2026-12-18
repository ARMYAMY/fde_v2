import {
  requirementOrder,
  orderRequirementCards,
} from "../../../../domain/project/requirementOrder";
import { isBrowserProject } from "./demo/enabled";
import { TaskCards } from "./TaskCards";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { RequirementCard } from "./RequirementCard";
import { RequirementGantt } from "./RequirementGantt";
import { usePlanModel, type PlanProps } from "./PlanModel";
import { useRequirementTitles } from "./useRequirementTitles";
import { PlanEntrance } from "./PlanEntrance";
import "./PlanViews.css";
export { FusionPlan } from "./PlanCalendar";

export function FusionRequirements(props: PlanProps) {
  const [params] = useSearchParams();
  const reqTarget = Number(params.get("requirement") ?? params.get("id"));
  const taskTarget = Number(params.get("task"));
  return (
    <RequirementList
      key={props.projectId + ":" + reqTarget + ":" + taskTarget}
      {...props}
      reqTarget={reqTarget}
      taskTarget={taskTarget}
    />
  );
}
function scrollToRequirement(id: number, taskId?: number) {
  return requestAnimationFrame(() => {
    const requirement = document.getElementById("fusion-req-" + id);
    const element = taskId
      ? requirement?.querySelector('[data-task-id="' + taskId + '"]')
      : requirement;
    element?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "center",
    });
  });
}
function RequirementList({
  reqTarget,
  taskTarget,
  ...props
}: PlanProps & { reqTarget: number; taskTarget: number }) {
  const model = usePlanModel(props);
  const titles = useRequirementTitles(props.projectId);
  const [expanded, setExpanded] = useState<number[]>(() =>
    reqTarget ? [reqTarget] : []
  );
  const target = model.reqs.find(r => r.id === reqTarget);
  const validTask =
    !!taskTarget &&
    !!model.byRequirement.get(reqTarget)?.some(t => t.id === taskTarget);
  const ready = !model.loading && !!target;
  const create = trpc.requirement.create.useMutation();
  function reveal(id: number) {
    setExpanded(old => (old.includes(id) ? old : [...old, id]));
    scrollToRequirement(id);
  }
  useEffect(() => {
    if (!ready) return;
    const frame = scrollToRequirement(
      reqTarget,
      validTask ? taskTarget : undefined
    );
    return () => cancelAnimationFrame(frame);
  }, [ready, reqTarget, validTask, taskTarget]);
  async function add() {
    let id = 0;
    if (
      await model.run(async () => {
        const title = "新需求";
        const req = await titles.save(title, () =>
          create.mutateAsync({
            projectId: props.projectId,
            expectedProjectVersion: model.projectVersion,
            title,
            priority: "medium",
          })
        );
        id = req.id;
      }, "已新增需求")
    )
      reveal(id);
  }
  const order = requirementOrder(model.local);
  // Only the isolated sample derives its stages from the local planning view.
  const sampleStages = isBrowserProject(props.projectId)
    ? new Map(
        model.groups.flatMap(group =>
          group.rows.map(row => [row.id, group.stage] as const)
        )
      )
    : undefined;
  const rows = orderRequirementCards(model.reqs, order, sampleStages);
  if (model.error)
    return (
      <div role="alert" className="fp-empty">
        {model.error.message}
      </div>
    );
  if (model.loading)
    return (
      <div className="fp-empty" role="status">
        正在读取项目需求…
      </div>
    );
  return (
    <PlanEntrance className="fp-view" items=".p1-panel,.p15-requirement-card">
      <RequirementGantt model={model} onSelect={id => reveal(id)} />
      <section className="fp-panel p1-panel p15-requirements">
        <header className="fp-heading p1-panel-heading">
          <h2>项目需求</h2>
          <div className="fp-tools merge-requirement-actions">
            <label>
              <span>排序</span>
              <select
                className="merge-sort-select"
                aria-label="需求排序"
                value={order}
                onChange={e => {
                  const next = e.target.value;
                  if (next !== "stage" && next !== "asc" && next !== "desc")
                    return;
                  try {
                    model.setLocal(s => ({
                      ...s,
                      order: next,
                      orderExplicit: true,
                    }));
                  } catch {
                    return;
                  }
                }}
              >
                <option value="stage">默认（按阶段排序）</option>
                <option value="desc">最新在前（倒序）</option>
                <option value="asc">最早在前（正序）</option>
              </select>
            </label>
            {model.canWrite && model.memoryWrite && (
              <Button
                variant="outline"
                disabled={model.busy}
                onClick={() => void add()}
              >
                <Plus />
                添加需求
              </Button>
            )}
          </div>
        </header>
        {model.versionMissing && (
          <div role="alert" className="mx-3 mb-3 flex flex-wrap items-center gap-2 text-sm text-amber-800 sm:mx-[18px]">
            <span>未能读取最新项目版本，重试成功后可继续编辑。</span>
            <Button
              size="sm"
              variant="outline"
              disabled={model.sorting || model.readingVersion}
              onClick={() => void model.readOrderVersion()}
            >
              重试读取项目版本
            </Button>
          </div>
        )}
        {!rows.length && <p className="fp-empty">暂无项目需求</p>}
        <div className="p15-requirement-list">
          {rows.map(req => (
            <RequirementCard
              key={req.id}
              req={req}
              model={model}
              titles={titles}
              expanded={expanded.includes(req.id)}
              toggle={() =>
                setExpanded(old =>
                  old.includes(req.id)
                    ? old.filter(id => id !== req.id)
                    : [...old, req.id]
                )
              }
              focusTask={reqTarget === req.id ? taskTarget : undefined}
            />
          ))}
        </div>
        {model.tasks.some(task => !task.requirements.length) && <section className="mt-4">
          <h3 className="text-sm font-semibold">待核对归属的历史任务</h3>
          <TaskCards tasks={model.tasks.filter(task => !task.requirements.length)} model={model} editable />
        </section>}
      </section>
    </PlanEntrance>
  );
}
