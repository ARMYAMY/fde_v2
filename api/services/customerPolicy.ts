import { TRPCError } from "@trpc/server";
import { desc, eq } from "drizzle-orm";
import type { AnySQLiteTable, SQLiteColumn } from "drizzle-orm/sqlite-core";
import { customerGroups, customers } from "@db/schema";
import { getDb } from "../queries/connection";

/**
 * 客户/客户组写权限策略。
 *
 * 归属定义（当前代码里唯一可用的创建人字段）：
 * - 一次拜访记录（customers 行）归 `customers.user_id`；为空的存量/内置数据视为团队公共资产，
 *   只有管理员可写。
 * - 客户组（稳定客户身份）没有 owner 字段，因此采用最保守解释：以组内“最新一次拜访”的
 *   创建人为组级写权限持有人；管理员不受限。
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

/** 客户组内“最新一次拜访”，排序口径与 customerGroup.setStage 保持一致。 */
export async function latestVisitForGroup(groupId: number) {
  const rows = await getDb()
    .select({ id: customers.id, userId: customers.userId })
    .from(customers)
    .where(eq(customers.customerGroupId, groupId))
    .orderBy(desc(customers.visitAt), desc(customers.id))
    .limit(1);
  return rows[0] ?? null;
}

export async function canWriteCustomerGroup(
  actor: CustomerActor,
  groupId: number
): Promise<boolean> {
  if (actor.role === "admin") return true;
  const latest = await latestVisitForGroup(groupId);
  return latest !== null && latest.userId === actor.id;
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
