import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { TaskOrder, TaskOrderInput } from "@contracts/taskOrder";
import type { Model, Task } from "@/components/project/fusion/PlanModel";
import { useNotify } from "@/components/common/AppNotifications";
import { useAuth } from "@/hooks/useAuth";
import { createBusinessId } from "@/lib/businessId";
import { trpc } from "@/providers/trpc";
import { completeOrder, sameOrder } from "../../../../domain/project/taskOrder";
import { beginTaskDrag } from "./taskDrag";

// A local identity change cancels work. Authorization always uses the server session.
function sameAccount(actorId: number) {
  try {
    return JSON.parse(localStorage.getItem("ai_fde_user") ?? "null")?.id === actorId;
  } catch {
    return false;
  }
}

export function useTaskOrder(model: Model, tasks: Task[], requirementId?: number) {
  const { user } = useAuth();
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

  async function send(input: TaskOrderInput, active: () => boolean, verifyActor: () => Promise<void>) {
    const submit = () => {
      if (!active()) throw Error("登录账号已变化");
      return utils.client.projectPlan.reorderTasks.mutate(input, { signal: AbortSignal.timeout(12000) });
    };
    try {
      return await submit();
    } catch (error) {
      // Only an ambiguous transport failure can be replayed, with the exact same key and version.
      if (!active() || (error as { data?: unknown })?.data) throw error;
      await verifyActor();
      return submit();
    }
  }

  // One writer per expanded requirement. Keep the most recent drop while a save is running.
  async function save(id: number, base: TaskOrder, next: number[], actorId: number) {
    if (!sameAccount(actorId)) return;
    if (pending.current) {
      if (!pending.current.failed) {
        pending.current.desired = next;
        setPreview(next);
      }
      return;
    }
    const release = model.beginOrder();
    if (!release) return;
    setPreview(next);
    const session = { order: base, desired: next, failed: false };
    pending.current = session;
    let revoked = false;
    const active = () => !revoked && sameAccount(actorId);
    // The shared cookie can change before the other tab publishes its storage event.
    // Check it before replaying or advancing a queue, without populating the auth cache.
    async function verifyActor() {
      if (active()) {
        const { user: current } = await utils.client.auth.me.query(undefined, { signal: AbortSignal.timeout(12000) });
        if (current?.id !== actorId) revoked = true;
      }
      if (!active()) throw Error("登录账号已变化");
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key !== "ai_fde_user" && e.key !== null) return;
      revoked = true;
      session.failed = true;
      cancel.current?.();
      setPreview(undefined);
    };
    window.addEventListener("storage", onStorage);
    try {
      while (!sameOrder(session.order.taskIds, session.desired)) {
        const desired = session.desired;
        const expectedVersion = session.order.version;
        const saved = await send({ projectId, requirementId: id, taskIds: desired,
          expectedActorId: actorId, operationId: createBusinessId(), expectedVersion }, active, verifyActor);
        if (!active()) return;
        if (("superseded" in saved && saved.superseded) || !sameOrder(saved.taskIds, desired))
          throw Error("其他成员已调整任务，请核对最新顺序");
        try {
          if (!sameOrder(session.desired, desired)) await verifyActor();
        } finally {
          // A previous read can finish after setData. Cancel it before advancing our own
          // snapshot, then check both the account and the cached version again.
          if (active() && utils.projectPlan.list.getData({ projectId })?.taskOrders[id]?.version === expectedVersion)
            await utils.projectPlan.list.cancel({ projectId });
          if (active()) {
            utils.projectPlan.list.setData({ projectId }, plan =>
              plan?.taskOrders[id]?.version === expectedVersion
                ? { ...plan, taskOrders: { ...plan.taskOrders, [id]: saved } }
                : plan);
            session.order = saved;
          }
        }
      }
    } catch (error) {
      session.failed = true;
      if (active()) notify.error("任务排序未确认，正在重新读取", error instanceof Error ? error.message : "请刷新核对");
    } finally {
      pending.current = null;
      setPreview(undefined);
      try {
        if (!active()) {
          session.failed = true;
          notify.error("登录账号已变化，已停止排序，请刷新核对");
        } else if (!await model.refreshAfterOrder() && active()) {
          notify.error("无法读取最新任务顺序，请刷新核对");
        }
      } finally {
        window.removeEventListener("storage", onStorage);
        release();
      }
    }
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    const actorId = user?.id;
    if (!actorId || !requirementId || !order?.sortable || !model.canWrite || !model.planEnabled ||
      model.editing || shown.length < 2 || !sameAccount(actorId)) return;
    cancel.current?.();
    // An earlier save can finish between pointer down and pointer up. Only
    // advance to our own acknowledged version, never adopt another writer's.
    const previous = pending.current;
    cancel.current = beginTaskDrag(event, shown, next => {
      if (!previous?.failed) void save(requirementId, previous?.order ?? order, next, actorId);
    });
  }
  return { rows: order ? shown.map(id => byId.get(id)!) : tasks, start };
}
