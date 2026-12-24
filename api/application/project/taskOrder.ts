import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { TaskOrder, TaskOrderInput } from "../../../contracts/taskOrder";
import { readTaskOrders, writeTaskOrder } from "../../../db/repositories/project-plan/taskOrder";
import { completeOrder, orderedTasks, sameOrder } from "../../../domain/project/taskOrder";
import { requireRequirementEditor } from "./requirements";

type Data = ReturnType<typeof readTaskOrders>;
type Rows = Data["rows"];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function version(rows: Rows, revision: number) {
  return digest([revision, rows.map(row => [row.linkId, row.taskId])]);
}

function snapshot(rows: Rows, event?: Data["snapshots"][number]): TaskOrder {
  const links = event?.data?.linkIds;
  if (event && (!Array.isArray(links) || !links.every(Number.isSafeInteger)))
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "任务排序记录异常，请联系管理员" });
  return {
    version: version(rows, event?.id ?? 0),
    taskIds: orderedTasks(rows, Array.isArray(links) ? links : []),
    sortable: rows.every(row => row.single),
  };
}

// Called only after projectPlan.list has authorized project visibility.
export function planTaskOrders(projectId: number) {
  const { rows, snapshots } = readTaskOrders(projectId);
  const latest = new Map(snapshots.map(event => [event.target, event]));
  const groups = new Map<number, Rows>();
  for (const row of rows) {
    const group = groups.get(row.requirementId) ?? [];
    group.push(row);
    groups.set(row.requirementId, group);
  }
  const orders: Record<number, TaskOrder> = {};
  for (const [id, group] of groups) orders[id] = snapshot(group, latest.get(id));
  return orders;
}

export function reorderTasks(actorId: number, input: TaskOrderInput) {
  const { projectId, requirementId, taskIds, operationId, expectedVersion } = input;
  // The cookie authenticates the writer. The drag's actor is only a precondition.
  if (input.expectedActorId !== actorId)
    throw new TRPCError({ code: "FORBIDDEN", message: "登录账号已变化，请刷新后再排序" });
  return writeTaskOrder(store => {
    const { project } = requireRequirementEditor(store, actorId, projectId);
    const { rows, snapshots } = store.read(projectId, requirementId);
    if (!rows.length) throw new TRPCError({ code: "NOT_FOUND", message: "需求或任务不存在，请刷新" });
    const current = snapshot(rows, snapshots[0]);
    const uniqueKey = `task_order:${actorId}:${operationId}`;
    const hash = digest([projectId, requirementId, expectedVersion, taskIds]);
    const prior = store.receipt(uniqueKey);
    if (prior) {
      if (prior.data?.hash !== hash) throw new TRPCError({ code: "CONFLICT", message: "同一次排序的内容已变化" });
      const links = prior.data.linkIds;
      const superseded = prior.id !== snapshots[0]?.id || !current.sortable ||
        !Array.isArray(links) || !completeOrder(rows.map(row => row.linkId), links);
      return { ...current, superseded };
    }
    if (!current.sortable) throw new TRPCError({ code: "CONFLICT", message: "请先修复任务归属" });
    if (expectedVersion !== current.version)
      throw new TRPCError({ code: "CONFLICT", message: "任务或顺序已变化，请核对后再拖动" });
    if (!completeOrder(current.taskIds, taskIds))
      throw new TRPCError({ code: "BAD_REQUEST", message: "必须完整且不重复地提交同一需求下的任务" });
    if (sameOrder(current.taskIds, taskIds)) return current;

    const linkByTask = new Map(rows.map(row => [row.taskId, row.linkId]));
    store.record({
      project, actorId, uniqueKey, entityType: "requirement", entityId: requirementId,
      eventType: "project_state", title: "调整需求内任务顺序", importance: "detail",
      metadata: { hash, linkIds: taskIds.map(id => linkByTask.get(id)!) },
      beforeJson: { taskIds: current.taskIds }, afterJson: { taskIds },
    });
    const saved = store.receipt(uniqueKey);
    if (!saved) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "排序记录未写入" });
    return { ...current, taskIds, version: version(rows, saved.id) };
  });
}
