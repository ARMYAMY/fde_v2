import { eq, isNotNull } from "drizzle-orm";
import { getDb, type AppDatabase } from "../../../api/queries/connection";
import { normalizeCustomerGroupName } from "../../customerGroupIdentity";
import { customerGroups, customerMasterProfiles, customers } from "../../schema";

type Reader = Pick<AppDatabase, "select">;

// Old uploads can have a name but no link yet. A real group ID always wins over its display name.
export function writeTarget(groupId: number | null, name: string, db: Reader = getDb()) {
  return db.select({ id: customerGroups.id, ownerId: customerMasterProfiles.initialFollowerUserId })
    .from(customerGroups)
    .leftJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
    .where(groupId == null ? eq(customerGroups.normalizedName, normalizeCustomerGroupName(name))
      : eq(customerGroups.id, groupId)).get();
}

export function visitWriteTarget(id: number, db: Reader = getDb()) {
  const visit = db.select({ id: customers.id, name: customers.name,
    userId: customers.userId, groupId: customers.customerGroupId })
    .from(customers).where(eq(customers.id, id)).get();
  if (!visit) return;
  const target = writeTarget(visit.groupId, visit.name, db);
  if (visit.groupId != null && !target) return;
  return { id, userId: visit.userId, ownerId: target?.ownerId ?? null };
}

export function assignedOwners() {
  const rows = getDb().select({ id: customerGroups.id, name: customerGroups.normalizedName,
    owner: customerMasterProfiles.initialFollowerUserId })
    .from(customerGroups)
    .innerJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
    .where(isNotNull(customerMasterProfiles.initialFollowerUserId)).all();
  const ids = new Map(rows.map(row => [row.id, row.owner]));
  const names = new Map(rows.map(row => [row.name, row.owner]));
  return (id: number | null, name: string) =>
    (id === null ? names.get(normalizeCustomerGroupName(name)) : ids.get(id)) ?? null;
}
