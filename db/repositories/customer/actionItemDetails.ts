import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { actionItemEvents, actionItems } from "../../schema";

type ActionItemRow = typeof actionItems.$inferSelect;
type ActionItemDetails = Pick<ActionItemRow, "content" | "dueDate" | "priority" | "notes">;

export function withActionItemDetailsTransaction<T>(work: (tx: AppTransaction) => T): T {
  return getDb().transaction(work, { behavior: "immediate" });
}

export function readActionItemDetailsIn(tx: AppTransaction, itemId: number) {
  return tx.select().from(actionItems).where(eq(actionItems.id, itemId)).get();
}

export function findActionItemDetailsDuplicateIn(tx: AppTransaction, itemId: number, fingerprint: string) {
  return tx.select({ id: actionItems.id }).from(actionItems)
    .where(and(eq(actionItems.fingerprint, fingerprint), ne(actionItems.id, itemId))).get();
}

export function saveActionItemDetailsIn(
  tx: AppTransaction,
  actorId: number,
  item: ActionItemRow,
  expectedVersion: number,
  details: ActionItemDetails,
  fingerprint: string | undefined,
) {
  const updated = tx.update(actionItems).set({
    ...details,
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    updatedAt: new Date(),
    statusSource: "human",
    version: sql`${actionItems.version} + 1`,
  }).where(and(eq(actionItems.id, item.id), eq(actionItems.version, expectedVersion)))
    .returning().get();
  if (!updated) return undefined;
  tx.insert(actionItemEvents).values({
    actionItemId: item.id,
    eventType: "details_changed",
    oldValueJson: {
      content: item.content,
      dueDate: item.dueDate,
      priority: item.priority,
      notes: item.notes,
    },
    newValueJson: details,
    createdBy: actorId,
  }).run();
  return updated;
}
