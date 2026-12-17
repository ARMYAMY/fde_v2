import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { TaskOrder, TaskOrderInput } from "@contracts/taskOrder";
import type { Model, Task } from "@/components/project/fusion/PlanModel";
import { useNotify } from "@/components/common/AppNotifications";
import { createBusinessId } from "@/lib/businessId";
import { trpc } from "@/providers/trpc";
import { completeOrder, sameOrder } from "../../../../domain/project/taskOrder";
import { beginTaskDrag } from "./taskDrag";

export function useTaskOrder(model: Model, tasks: Task[], requirementId?: number) {
  const { projectId } = model;
  const server = requirementId ? model.taskOrders?.[requirementId] : undefined;
  const [preview, setPreview] = useState<number[]>();
  const pending = useRef<{ order: TaskOrder; desired: number[]; failed: boolean } | null>(null);
  const cancel = useRef<(() => void) | undefined>(undefined);
  const utils = trpc.useUtils();
  const notify = useNotify();
  useEffect(() => () => cancel.current?.(), []);
  const byId = new Map(tasks.map(task => [task.id, task]));
  const ids = [...byId.keys()];
  const order = server && completeOrder(ids, server.taskIds) ? server : undefined;
  const shown = preview && completeOrder(ids, preview) ? preview : order?.taskIds ?? ids;

  async function send(input: TaskOrderInput) {
    const submit = () => utils.client.projectPlan.reorderTasks.mutate(input, { signal: AbortSignal.timeout(12000) });
    try {
      return await submit();
    } catch (error) {
      // Only an ambiguous transport failure can be replayed, with the exact same key and version.
      if ((error as { data?: unknown })?.data) throw error;
      return submit();
    }
  }

  // One writer per expanded requirement. Keep the most recent drop while a save is running.
  async function save(id: number, base: TaskOrder, next: number[]) {
    setPreview(next);
    if (pending.current) {
      pending.current.desired = next;
      return;
    }
    const session = { order: base, desired: next, failed: false };
    pending.current = session;
    try {
      while (!sameOrder(session.order.taskIds, session.desired)) {
        const desired = session.desired;
        const saved = await send({ projectId, requirementId: id, taskIds: desired,
          operationId: createBusinessId(), expectedVersion: session.order.version });
        if (("superseded" in saved && saved.superseded) || !sameOrder(saved.taskIds, desired))
          throw Error("其他成员已调整任务，请核对最新顺序");
        session.order = saved;
      }
      utils.projectPlan.list.setData({ projectId }, plan => plan && ({
        ...plan, taskOrders: { ...plan.taskOrders, [id]: session.order },
      }));
    } catch (error) {
      session.failed = true;
      notify.error("任务排序未确认，正在重新读取", error instanceof Error ? error.message : "请刷新核对");
    } finally {
      pending.current = null;
      setPreview(undefined);
      await model.refresh().catch(() => notify.error("无法读取最新任务顺序，请刷新核对"));
    }
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (!requirementId || !order?.sortable || !model.canWrite || !model.planEnabled || model.busy || shown.length < 2) return;
    cancel.current?.();
    // An earlier save can finish between pointer down and pointer up. Only
    // advance to our own acknowledged version, never adopt another writer's.
    const previous = pending.current;
    cancel.current = beginTaskDrag(event, shown, next => {
      if (!previous?.failed) void save(requirementId, previous?.order ?? order, next);
    });
  }
  return { rows: order ? shown.map(id => byId.get(id)!) : tasks, start };
}
