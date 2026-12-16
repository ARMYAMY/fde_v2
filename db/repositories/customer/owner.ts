import { eq } from "drizzle-orm";
import { getDb } from "../../../api/queries/connection";
import { auditLogs, customerGroups, customerMasterProfiles, users } from "../../schema";

export function withCustomerOwnerChange<T>(
  groupId: number,
  actorId: number,
  change: (data: {
    actor: { id: number; role: string; status: string; mustChangePassword: boolean } | undefined;
    ownerId: number | null | undefined;
    isApproved: (id: number) => boolean;
    save: (nextId: number) => void;
  }) => T,
) {
  // Acquire the write lock before reading the current owner, including when no profile exists.
  return getDb().transaction(tx => {
    const actor = tx.select({ id: users.id, role: users.role, status: users.status,
      mustChangePassword: users.mustChangePassword }).from(users).where(eq(users.id, actorId)).get();
    const group = tx.select({ ownerId: customerMasterProfiles.initialFollowerUserId })
      .from(customerGroups)
      .leftJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
      .where(eq(customerGroups.id, groupId)).get();
    return change({
      actor,
      ownerId: group?.ownerId,
      isApproved(id) {
        return tx.select({ status: users.status }).from(users).where(eq(users.id, id)).get()?.status === "approved";
      },
      save(nextId) {
        // This existing column is the single binding used by master reads and writes.
        const binding = { initialFollowerUserId: nextId };
        tx.insert(customerMasterProfiles).values({ customerGroupId: groupId, ...binding })
          .onConflictDoUpdate({ target: customerMasterProfiles.customerGroupId, set: binding }).run();
        tx.insert(auditLogs).values({
          actorUserId: actorId, entityType: "customer_group", entityId: groupId,
          action: "customer.owner.transfer",
          beforeJson: { ownerUserId: group?.ownerId ?? null }, afterJson: { ownerUserId: nextId },
        }).run();
      },
    });
  }, { behavior: "immediate" });
}
