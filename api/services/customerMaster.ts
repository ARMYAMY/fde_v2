import { historicIndustry, canMaintainMaster } from "../../domain/customer/masterAccess";
import { linkLegacyCustomerVisits } from "../../db/repositories/customer/masterRead";
export { linkLegacyCustomerVisits };
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";
import { customerGroups, customerMasterProfiles, customers, stages } from "@db/schema";
import { getDb, type AppDatabase } from "../queries/connection";
import { canWriteCustomerGroupIn, type CustomerActor } from "./customerPolicy";

type Reader = Pick<AppDatabase, "select">;
type MasterFields = { name: string; industry?: string; focusStageId?: number | null };

const duplicateMessage = "已存在同名客户，请使用已有客户";

function canWriteMaster(actor: CustomerActor, groupId: number, followerId: number | null | undefined, db: Reader) {
  return canMaintainMaster(actor, followerId, followerId == null && canWriteCustomerGroupIn(actor, groupId, db));
}

function validateFocusStage(db: Reader, stageId: number | null | undefined) {
  if (stageId == null) return;
  const stage = db.select({ id: stages.id }).from(stages).where(eq(stages.id, stageId)).get();
  if (!stage) throw new TRPCError({ code: "BAD_REQUEST", message: "请选择有效的重点方向阶段" });
}

export function createCustomerMaster(actor: CustomerActor, fields: MasterFields) {
  const db = getDb();
  const normalizedName = normalizeCustomerGroupName(fields.name);
  return db.transaction(tx => {
    linkLegacyCustomerVisits(tx);
    const existing = tx.select({ id: customerGroups.id, name: customerGroups.name })
      .from(customerGroups).where(eq(customerGroups.normalizedName, normalizedName)).get();
    if (existing) return { ...existing, existed: true };

    validateFocusStage(tx, fields.focusStageId);
    const group = tx.insert(customerGroups).values({ name: fields.name, normalizedName })
      .returning({ id: customerGroups.id, name: customerGroups.name }).get();
    tx.insert(customerMasterProfiles).values({
      customerGroupId: group.id,
      industry: fields.industry || null,
      focusStageId: fields.focusStageId ?? null,
      initialFollowerUserId: actor.id,
    }).run();
    return { ...group, existed: false };
  }, { behavior: "immediate" });
}

export function updateCustomerMaster(actor: CustomerActor, groupId: number, fields: MasterFields) {
  const db = getDb();
  return db.transaction(tx => {
    const group = tx.select().from(customerGroups).where(eq(customerGroups.id, groupId)).get();
    if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
    const profile = tx.select().from(customerMasterProfiles)
      .where(eq(customerMasterProfiles.customerGroupId, groupId)).get();
    if (!canWriteMaster(actor, groupId, profile?.initialFollowerUserId, tx)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "你只有此客户的查看权限" });
    }
    linkLegacyCustomerVisits(tx);
    const normalizedName = normalizeCustomerGroupName(fields.name);
    const duplicate = tx.select({ id: customerGroups.id }).from(customerGroups)
      .where(eq(customerGroups.normalizedName, normalizedName)).get();
    if (duplicate && duplicate.id !== groupId) {
      throw new TRPCError({ code: "CONFLICT", message: duplicateMessage });
    }
    if (fields.industry === "") {
      const industries = tx.select({ industry: customers.industry }).from(customers)
        .where(eq(customers.customerGroupId, groupId)).all();
      if (profile?.industry || industries.some(visit => historicIndustry(visit.industry))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "客户已有行业，请填写正确的行业后再保存" });
      }
    }
    validateFocusStage(tx, fields.focusStageId);
    tx.update(customerGroups).set({ name: fields.name, normalizedName, updatedAt: new Date() })
      .where(eq(customerGroups.id, groupId)).run();
    if (fields.industry === undefined && fields.focusStageId === undefined) {
      return { id: groupId, name: fields.name };
    }
    const values = { industry: fields.industry === undefined ? profile?.industry ?? null : fields.industry || null,
      focusStageId: fields.focusStageId === undefined ? profile?.focusStageId ?? null : fields.focusStageId };
    tx.insert(customerMasterProfiles).values({ customerGroupId: groupId, ...values })
      .onConflictDoUpdate({ target: customerMasterProfiles.customerGroupId, set: values }).run();
    return { id: groupId, name: fields.name };
  }, { behavior: "immediate" });
}

export { canWriteMaster };
