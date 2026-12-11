import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { desc, eq, isNull } from "drizzle-orm";
import { PENDING_VISIT_MATERIALS, type SaveVisitMaterialsInput } from "@contracts/visitMaterials";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";
import { customerGroups, customers } from "@db/schema";
import {
  ensureVisitMaterialsTable, findInitialVisitMaterials, insertInitialVisitMaterials, readVisitMaterials,
} from "@db/repositories/customer/visitMaterials";
import { getDb } from "../queries/connection";
import { assertVisitAtNotFuture, canWriteCustomerGroupIn, type CustomerActor } from "./customerPolicy";
import { assertCanReadVisitRawData } from "./visitAccessPolicy";

export function saveVisitMaterials(
  actor: CustomerActor & { displayName: string | null; username: string },
  input: SaveVisitMaterialsInput,
) {
  assertVisitAtNotFuture(input.visitAt);
  const slug = `visit-material-${actor.id}-${input.submissionId}`;
  const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const db = getDb();
  if (!ensureVisitMaterialsTable()) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前数据库需升级后才能保存拜访资料，请联系管理员" });
  }

  return db.transaction(tx => {
    const prior = tx.select({
      id: customers.id, userId: customers.userId, name: customers.name,
      groupId: customers.customerGroupId, source: customers.source,
    }).from(customers).where(eq(customers.slug, slug)).get();
    if (prior) {
      const material = findInitialVisitMaterials(tx, prior.id);
      if (prior.userId !== actor.id || prior.source !== PENDING_VISIT_MATERIALS ||
          prior.groupId == null || material?.requestHash !== requestHash) {
        throw new TRPCError({ code: "CONFLICT", message: "该提交已使用，请从客户沟通记录核对已保存的资料" });
      }
      return { visitId: prior.id, customerGroupId: prior.groupId, customerName: prior.name, slug };
    }

    const newName = input.newCustomerName ?? "";
    const normalizedName = normalizeCustomerGroupName(newName);
    const existing = tx.select().from(customerGroups).where(input.customerGroupId
      ? eq(customerGroups.id, input.customerGroupId)
      : eq(customerGroups.normalizedName, normalizedName)).get();
    if (input.customerGroupId && !existing) {
      throw new TRPCError({ code: "NOT_FOUND", message: "客户组不存在，请重新选择客户" });
    }
    if (existing && !canWriteCustomerGroupIn(actor, existing.id, tx)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "只能为自己负责的客户登记拜访资料" });
    }
    if (!existing && tx.select({ name: customers.name }).from(customers)
      .where(isNull(customers.customerGroupId)).all()
      .some(visit => normalizeCustomerGroupName(visit.name) === normalizedName)) {
      throw new TRPCError({ code: "CONFLICT", message: "已有同名客户，请刷新客户列表并选择已有客户" });
    }
    const group = existing ?? tx.insert(customerGroups).values({
      name: newName, normalizedName,
    }).returning().get();
    // 目录按拜访名称导航。优先归入组名对应的目录，组改名后仍可沿用历史目录。
    const directoryVisit = existing ? tx.select({ name: customers.name, industry: customers.industry })
      .from(customers)
      .where(eq(customers.customerGroupId, group.id))
      .orderBy(desc(eq(customers.name, group.name)), eq(customers.source, PENDING_VISIT_MATERIALS),
        desc(customers.visitAt), desc(customers.id))
      .limit(1).get() : null;
    const customerName = directoryVisit?.name ?? group.name;
    const visit = tx.insert(customers).values({
      slug,
      name: customerName,
      industry: directoryVisit?.industry ?? null,
      customerGroupId: group.id,
      data: {},
      source: PENDING_VISIT_MATERIALS,
      userId: actor.id,
      createdByName: actor.displayName || actor.username,
      visitNumber: input.visitNumber ?? null,
      visitPurpose: input.visitPurpose || null,
      visitAt: input.visitAt === undefined ? null : new Date(input.visitAt * 1000),
    }).returning({ id: customers.id }).get();
    insertInitialVisitMaterials(tx, {
      visitId: visit.id,
      content: input.content,
      participants: input.participants || null,
      fileName: input.fileName ?? null,
      requestHash,
    });
    return { visitId: visit.id, customerGroupId: group.id, customerName, slug };
  }, { behavior: "immediate" });
}

export async function getVisitMaterials(actor: CustomerActor, visitId: number) {
  await assertCanReadVisitRawData(actor, visitId);
  return readVisitMaterials(visitId, 1);
}
