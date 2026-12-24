import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import type { AnySQLiteTable, SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  customerGroups,
  customerStageHistory,
  stages,
  customerMasterProfiles,
  customers,
  groupRoleAssignments,
} from "@db/schema";
import { ownerVisitOrder } from "../../db/repositories/customer/masterRead";
import { getDb, type AppDatabase, type AppTransaction } from "../queries/connection";

import { canMaintainMaster } from "../../domain/customer/masterAccess";
import { approvedCustomers } from "../../db/repositories/access/grants";
import { assignedOwners, visitWriteTarget, writeTarget } from "../../db/repositories/customer/writeScope";

// 明确归属优先；未指定时，拜访子项仍归创建者，组级职责另按原规则判断。
export type CustomerActor = { id: number; role: string };
export type CustomerResource = { userId: number | null; ownerId: number | null };

export function canWriteCustomer(
  actor: CustomerActor,
  customer: CustomerResource
): boolean {
  return canMaintainMaster(actor, customer.ownerId, customer.userId === actor.id);
}

export function customerWriteFlags(actor: CustomerActor) {
  const lookup = assignedOwners();
  return (groupId: number | null, name: string, userId: number | null) =>
    canWriteCustomer(actor, { userId, ownerId: lookup(groupId, name) });
}

export type CustomerWriteTransaction = AppTransaction;

// SQLite 先取得写锁，再读取真实归属。回调内只做同步数据库操作，异步任务在提交后触发。
export function withCustomerMutation<T>(write: (tx: CustomerWriteTransaction) => T) {
  return getDb().transaction(tx => {
    const result = write(tx);
    if (result instanceof Promise) throw new Error("客户写事务不允许异步回调");
    return result;
  }, { behavior: "immediate" });
}

export function requireAssignedOwner(tx: CustomerWriteTransaction, actor: CustomerActor, groupId: number | null, name: string) {
  const target = writeTarget(groupId, name, tx);
  if (groupId != null && !target) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  // A grant-only reader of an unassigned master must not become its latest editor by registering a visit.
  if (target && target.ownerId == null && approvedCustomers(actor.id, target.id).has(target.id)
    && !canWriteCustomerGroupIn(actor, target.id, getDb())) {
    throw new TRPCError({ code: "FORBIDDEN", message: "当前客户仅有查看权限" });
  }
  if (target?.ownerId != null && !canMaintainMaster(actor, target.ownerId, false)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "仅当前负责人或管理员可修改客户资料" });
  }
}

export function assertCanWriteCustomer(
  actor: CustomerActor,
  customer: CustomerResource,
  message = "无权修改该客户资料"
): void {
  if (!canWriteCustomer(actor, customer)) {
    throw new TRPCError({ code: "FORBIDDEN", message });
  }
}

/** 按 customerId 强制写权限；不存在时返回 NOT_FOUND。 */
export function requireCustomerWrite(
  tx: CustomerWriteTransaction,
  actor: CustomerActor,
  customerId: number,
  message = "无权修改该客户资料"
): CustomerResource & { id: number } {
  const target = visitWriteTarget(customerId, tx);
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  assertCanWriteCustomer(actor, target, message);
  return target;
}

/**
 * 子表（痛点/POC/进度/里程碑/简报等）写权限：先按记录 id 找到其 customer_id，
 * 再按客户当前归属判定。表需同时具备 id 与 customerId 列。
 */
export function requireCustomerChildWrite(
  tx: CustomerWriteTransaction,
  actor: CustomerActor,
  table: AnySQLiteTable,
  recordId: number,
  message = "无权修改该客户的子项"
): void {
  const idColumn = (table as unknown as { id: SQLiteColumn }).id;
  const customerIdColumn = (table as unknown as { customerId: SQLiteColumn })
    .customerId;
  const row = tx
    .select({ customerId: customerIdColumn })
    .from(table)
    .where(eq(idColumn, recordId))
    .get();
  const customerId = row?.customerId;
  if (typeof customerId !== "number") {
    throw new TRPCError({ code: "NOT_FOUND", message: "记录不存在" });
  }
  requireCustomerWrite(tx, actor, customerId, message);
}

/** 优先取已整理拜访；待整理材料不能改变已有客户组的归属和阶段。 */
export function latestVisitForGroup(groupId: number, db: Pick<AppDatabase, "select"> = getDb()) {
  return db
    .select({ id: customers.id, userId: customers.userId, stageId: customers.stageId })
    .from(customers)
    .where(eq(customers.customerGroupId, groupId))
    .orderBy(...ownerVisitOrder())
    .limit(1)
    .get() ?? null;
}

/** 允许的未来时钟误差：避免浏览器/服务器时钟偏差把“现在”误判成未来。 */
export const VISIT_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * 未来 visitAt 会改写 `latestVisitForGroup` 的排序，让提交人长期占据客户组写权限。
 * 因此服务端只接受“现在”之前（含 5 分钟时钟容差）的拜访时间；历史补录不受限。
 * 入参为 unix 秒，比较基于绝对时间，与提交端时区无关。
 */
export function isVisitAtInFuture(
  visitAtSeconds: number,
  nowMs = Date.now()
): boolean {
  return visitAtSeconds * 1000 > nowMs + VISIT_AT_FUTURE_TOLERANCE_MS;
}

export function assertVisitAtNotFuture(
  visitAtSeconds: number | undefined,
  nowMs = Date.now()
): void {
  if (visitAtSeconds === undefined) return;
  if (isVisitAtInFuture(visitAtSeconds, nowMs)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "拜访时间不能晚于当前时间（最多允许 5 分钟时钟误差）",
    });
  }
}

/**
 * `group_role_assignments` 中属于“负责人”的角色集合（管理员通过 setGroupRole 配置）。
 * 与 `api/routers/actionItems.ts` 的 GroupRoleSchema 及前端“客户角色负责人”标签一致。
 * 未来若新增只读/观察类组角色，不得加入此列表，避免误放大写权限。
 */
export const CUSTOMER_GROUP_WRITABLE_ROLES: string[] = [
  "sales",
  "technical",
  "project_manager",
];

export function canWriteCustomerGroupIn(
  actor: CustomerActor,
  groupId: number,
  db: Pick<AppDatabase, "select">
): boolean {
  if (actor.role === "admin") return true;
  // Group operations may require an independent role, but that role cannot bypass an explicit owner.
  const profile = db.select({ owner: customerMasterProfiles.initialFollowerUserId })
    .from(customerMasterProfiles).where(eq(customerMasterProfiles.customerGroupId, groupId)).get();
  if (profile?.owner != null && profile.owner !== actor.id) return false;
  const role = db
    .select({ id: groupRoleAssignments.id })
    .from(groupRoleAssignments)
    .where(
      and(
        eq(groupRoleAssignments.customerGroupId, groupId),
        eq(groupRoleAssignments.userId, actor.id),
        inArray(groupRoleAssignments.role, CUSTOMER_GROUP_WRITABLE_ROLES)
      )
    )
    .limit(1)
    .get();
  return Boolean(role) || latestVisitForGroup(groupId, db)?.userId === actor.id;
}

// Briefs and milestones belong to the group. A named owner supersedes the legacy fallback.
export function canEditGroupChild(actor: CustomerActor, groupId: number, db: Pick<AppDatabase, "select"> = getDb()) {
  const group = writeTarget(groupId, "", db);
  return !!group && canMaintainMaster(actor, group.ownerId,
    group.ownerId == null && canWriteCustomerGroupIn(actor, groupId, db));
}

export { canEditGroupChild as canEditGroupChildIn };

export function requireGroupChildWrite(tx: CustomerWriteTransaction, actor: CustomerActor, groupId: number, message: string) {
  if (!canEditGroupChild(actor, groupId, tx)) {
    if (!writeTarget(groupId, "", tx)) throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
    throw new TRPCError({ code: "FORBIDDEN", message });
  }
}

export async function canWriteCustomerGroup(
  actor: CustomerActor,
  groupId: number
): Promise<boolean> {
  return canWriteCustomerGroupIn(actor, groupId, getDb());
}

/** 业务状态和阶段必须在同一写事务内核对当前归属，包括重复请求。 */
export function requireCustomerGroupWrite(
  tx: CustomerWriteTransaction,
  actor: CustomerActor,
  groupId: number,
  message = "只能修改自己负责的客户组"
) {
  const group = tx.select().from(customerGroups).where(eq(customerGroups.id, groupId)).get();
  if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
  if (!canWriteCustomerGroupIn(actor, groupId, tx)) throw new TRPCError({ code: "FORBIDDEN", message });
  return group;
}

// The newest visit carries the group's current stage. Check both entry points
// under the same lock as the history insert so a concurrent handover cannot slip in.
export function changeCustomerStage(actor: CustomerActor, target: { groupId: number } | { customerId: number },
  input: { stageId: number; note?: string }) {
  return getDb().transaction(tx => {
    const visit = "customerId" in target
      ? tx.select({ id: customers.id, name: customers.name, groupId: customers.customerGroupId, stageId: customers.stageId })
        .from(customers).where(eq(customers.id, target.customerId)).get()
      : undefined;
    if ("customerId" in target && !visit) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
    // 旧入口先存拜访后关联目录。只补本次命中的已有主档，校验失败随事务回滚。
    if (visit && visit.groupId == null) {
      const matched = writeTarget(null, visit.name, tx);
      if (matched) {
        tx.update(customers).set({ customerGroupId: matched.id, updatedAt: new Date() })
          .where(eq(customers.id, visit.id)).run();
        visit.groupId = matched.id;
      }
    }
    const groupId = "groupId" in target ? target.groupId : visit?.groupId;
    const latest = groupId == null ? null : latestVisitForGroup(groupId, tx);
    if (groupId != null && (!visit || latest?.id === visit.id)) {
      const group = requireCustomerGroupWrite(tx, actor, groupId, "只能修改自己负责的客户组阶段");
      const stage = tx.select().from(stages).where(eq(stages.id, input.stageId)).get();
      if (!stage) throw new TRPCError({ code: "NOT_FOUND", message: "阶段不存在" });
      if (stage.stageType !== group.primaryBusinessState) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "阶段类型与客户当前主要业务状态不匹配" });
      }
    } else if (visit) {
      const resource = visitWriteTarget(visit.id, tx);
      if (!resource) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
      assertCanWriteCustomer(actor, resource);
    }
    const row = visit ?? latest;
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "客户组暂无拜访记录" });
    if (row.stageId === input.stageId) return { success: true, changed: false };
    tx.update(customers).set({ stageId: input.stageId, updatedAt: new Date() }).where(eq(customers.id, row.id)).run();
    tx.insert(customerStageHistory).values({
      customerId: row.id, fromStageId: row.stageId, toStageId: input.stageId, changedBy: actor.id, note: input.note ?? null,
    }).run();
    return { success: true, changed: true };
  }, { behavior: "immediate" });
}
