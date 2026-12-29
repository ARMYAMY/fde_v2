import { and, eq, sql } from "drizzle-orm";
import { contactPrivacySetting, DEFAULT_CONTACT_ANONYMOUS } from "@contracts/customerContactPrivacy";
import type { ContactPrivacySetting, SetContactPrivacyInput } from "@contracts/customerContactPrivacy";
import { getDb, type AppDatabase, type AppTransaction } from "../../../api/queries/connection";
import { auditLogs, customerGroups, customerMasterProfiles, quoteSettings, users } from "../../schema";

type Reader = Pick<AppDatabase, "select">;
const action = "customer.contact_privacy.set";
const settingKey = (groupId: number) => `customer.contactPrivacy:${groupId}`;

// Reuse the existing namespaced settings store; business requests never run DDL.
export function readContactPrivacy(groupId: number, reader: Reader = getDb()): ContactPrivacySetting {
  const row = reader.select({ value: quoteSettings.value }).from(quoteSettings)
    .where(eq(quoteSettings.key, settingKey(groupId))).get();
  if (!row) return { anonymous: DEFAULT_CONTACT_ANONYMOUS, version: 0 };
  try {
    return contactPrivacySetting.parse(JSON.parse(row.value));
  } catch {
    throw new Error("客户联系人匿名设置格式无效，请联系维护者");
  }
}

export function readContactPrivacyActor(actorId: number, reader: Reader = getDb()) {
  return reader.select({ id: users.id, role: users.role, status: users.status, mustChangePassword: users.mustChangePassword })
    .from(users).where(eq(users.id, actorId)).get();
}

export function readContactPrivacyOwner(groupId: number, reader: Reader = getDb()) {
  return reader.select({ ownerUserId: customerMasterProfiles.initialFollowerUserId }).from(customerGroups)
    .leftJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
    .where(eq(customerGroups.id, groupId)).get();
}

function operations(tx: AppTransaction) {
  return {
    actor: (actorId: number) => readContactPrivacyActor(actorId, tx),
    owner: (groupId: number) => readContactPrivacyOwner(groupId, tx),
    read: (groupId: number) => readContactPrivacy(groupId, tx),
    receipt: (groupId: number, actorId: number, operationId: string) => tx.select({ value: auditLogs.afterJson })
      .from(auditLogs).where(and(eq(auditLogs.actorUserId, actorId), eq(auditLogs.entityType, "customer_group"),
        eq(auditLogs.entityId, groupId), eq(auditLogs.action, action),
        sql`json_extract(${auditLogs.afterJson}, '$.operationId') = ${operationId}`)).get()?.value,
    save(actorId: number, input: SetContactPrivacyInput, before: ContactPrivacySetting, after: ContactPrivacySetting) {
      tx.insert(quoteSettings).values({ key: settingKey(input.groupId), value: JSON.stringify(after), updatedAt: new Date() })
        .onConflictDoUpdate({ target: quoteSettings.key, set: { value: JSON.stringify(after), updatedAt: new Date() } }).run();
      tx.insert(auditLogs).values({
        actorUserId: actorId, entityType: "customer_group", entityId: input.groupId, action,
        beforeJson: { ...before },
        afterJson: { ...after, operationId: input.operationId, expectedVersion: input.expectedVersion,
          expectedOwnerUserId: input.expectedOwnerUserId },
      }).run();
    },
  };
}

export function contactPrivacyTransaction<T>(work: (store: ReturnType<typeof operations>) => T): T {
  // Lock before checking account, owner, receipt and version, including an absent setting.
  return getDb().transaction(tx => work(operations(tx)), { behavior: "immediate" });
}
