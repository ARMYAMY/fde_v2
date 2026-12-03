import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AnySQLiteTable, SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  customerGroups,
  customers,
  groupRoleAssignments,
} from "@db/schema";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { getDb, type AppDatabase, type AppTransaction } from "../queries/connection";

/**
 * 客户/客户组写权限策略。
 *
 * 归属定义（当前代码里唯一可用的创建人字段）：
 * - 一次拜访记录（customers 行）归 `customers.user_id`；为空的存量/内置数据视为团队公共资产，
 *   只有管理员可写。
 * - 客户组（稳定客户身份）没有 owner 字段，因此组级写权限取以下三类的并集：
 *   管理员、管理员显式指派到该组的负责人（`group_role_assignments`）、组内“最新一次
 *   拜访”的创建人。
 * - 管理员始终拥有全量读写权限。
 *
 * 读取不在此处限制：团队成员对所有客户保持现有只读可见能力。
 */
export type CustomerActor = { id: number; role: string };
export type CustomerResource = { userId: number | null };

export function canWriteCustomer(
  actor: CustomerActor,
  customer: CustomerResource
): boolean {
  return (
    actor.role === "admin" ||
    (customer.userId !== null && customer.userId === actor.id)
  );
}

export function assertCanWriteCustomer(
  actor: CustomerActor,
  customer: CustomerResource,
  message = "只能修改自己创建的客户"
): void {
  if (!canWriteCustomer(actor, customer)) {
    throw new TRPCError({ code: "FORBIDDEN", message });
  }
}

/** 按 customerId 强制写权限；不存在时返回 NOT_FOUND。 */
export async function requireCustomerWrite(
  actor: CustomerActor,
  customerId: number,
  message = "只能修改自己创建的客户"
): Promise<CustomerResource & { id: number }> {
  const rows = await getDb()
    .select({ id: customers.id, userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  if (!rows[0]) {
    throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  }
  assertCanWriteCustomer(actor, rows[0], message);
  return rows[0];
}

/**
 * 子表（痛点/POC/进度/里程碑/简报等）写权限：先按记录 id 找到其 customer_id，
 * 再按拜访创建人判定。表需同时具备 id 与 customerId 列。
 */
export async function requireCustomerChildWrite(
  actor: CustomerActor,
  table: AnySQLiteTable,
  recordId: number,
  message = "只能修改自己创建的客户资料"
): Promise<void> {
  const idColumn = (table as unknown as { id: SQLiteColumn }).id;
  const customerIdColumn = (table as unknown as { customerId: SQLiteColumn })
    .customerId;
  const rows = await getDb()
    .select({ customerId: customerIdColumn })
    .from(table)
    .where(eq(idColumn, recordId))
    .limit(1);
  const customerId = rows[0]?.customerId;
  if (typeof customerId !== "number") {
    throw new TRPCError({ code: "NOT_FOUND", message: "记录不存在" });
  }
  await requireCustomerWrite(actor, customerId, message);
}

type GroupReader = AppDatabase | AppTransaction;

/** 待整理拜访只在没有已整理记录时承接客户组归属和阶段。 */
export function latestVisitForGroup(groupId: number, reader: GroupReader = getDb()) {
  return reader
    .select({ id: customers.id, userId: customers.userId, stageId: customers.stageId, industry: customers.industry, name: customers.name })
    .from(customers)
    .where(eq(customers.customerGroupId, groupId))
    .orderBy(sql`${customers.source} = ${PENDING_VISIT_MATERIALS}`, desc(customers.visitAt), desc(customers.id))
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

export function canWriteCustomerGroupIn(reader: GroupReader, actor: CustomerActor, groupId: number): boolean {
  if (actor.role === "admin") return true;
  const assignment = reader
    .select({ id: groupRoleAssignments.id })
    .from(groupRoleAssignments)
    .where(
      and(
        eq(groupRoleAssignments.customerGroupId, groupId),
        eq(groupRoleAssignments.userId, actor.id),
        inArray(groupRoleAssignments.role, CUSTOMER_GROUP_WRITABLE_ROLES)
      )
    )
    .get();
  return Boolean(assignment) || latestVisitForGroup(groupId, reader)?.userId === actor.id;
}

export async function canWriteCustomerGroup(
  actor: CustomerActor,
  groupId: number
): Promise<boolean> {
  return canWriteCustomerGroupIn(getDb(), actor, groupId);
}

/** 客户组级写操作（改名/阶段/业务状态/转项目）统一守卫。 */
export async function requireCustomerGroupWrite(
  actor: CustomerActor,
  groupId: number,
  message = "只能修改自己负责的客户组"
): Promise<void> {
  if (await canWriteCustomerGroup(actor, groupId)) return;
  const group = await getDb()
    .select({ id: customerGroups.id })
    .from(customerGroups)
    .where(eq(customerGroups.id, groupId))
    .limit(1);
  if (!group[0]) {
    throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在" });
  }
  throw new TRPCError({ code: "FORBIDDEN", message });
}
