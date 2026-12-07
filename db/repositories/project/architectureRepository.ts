import { and, asc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../../api/queries/connection";
import type { ProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";
import {
  projectArchitectureFiles as files,
  projectArchitectureCollections as collections,
  projectArchitectureRevisions as revisions,
  projectArchitectureDrafts as drafts,
  projects,
  projectMembers,
} from "../../schema";

type Tx = ProjectWriteTransaction;
type Read = Pick<Tx, "select">;
export function architectureDraft(
  projectId: number,
  draftId: string,
  tx: Read = getDb()
) {
  return tx
    .select()
    .from(drafts)
    .where(and(eq(drafts.projectId, projectId), eq(drafts.draftId, draftId)))
    .get();
}
export function ensureArchitectureDraft(
  tx: Tx,
  projectId: number,
  draftId: string,
  actorId: number,
  expiresAt: Date
) {
  tx.insert(drafts)
    .values({ projectId, draftId, actorId, expiresAt })
    .onConflictDoNothing()
    .run();
  return architectureDraft(projectId, draftId, tx)!;
}
export function cancelArchitectureDraft(
  tx: Tx,
  projectId: number,
  draftId: string
) {
  tx.update(drafts)
    .set({ cancelled: 1 })
    .where(and(eq(drafts.projectId, projectId), eq(drafts.draftId, draftId)))
    .run();
}
export function architectureFile(
  projectId: number,
  key: string,
  tx: Read = getDb()
) {
  return tx
    .select()
    .from(files)
    .where(and(eq(files.projectId, projectId), eq(files.key, key)))
    .get();
}
export function architectureVersion(projectId: number, tx: Read = getDb()) {
  return (
    tx
      .select()
      .from(collections)
      .where(eq(collections.projectId, projectId))
      .get()?.version ?? 0
  );
}
export function architectureRevision(
  projectId: number,
  version: number,
  tx: Read = getDb()
) {
  return tx
    .select()
    .from(revisions)
    .where(
      and(eq(revisions.projectId, projectId), eq(revisions.version, version))
    )
    .get();
}
export function architectureOperation(
  projectId: number,
  operationId: string,
  tx: Read = getDb()
) {
  return tx
    .select()
    .from(revisions)
    .where(
      and(
        eq(revisions.projectId, projectId),
        eq(revisions.operationId, operationId)
      )
    )
    .get();
}
export function architectureUsage(projectId: number, tx: Read) {
  return (
    tx
      .select({ bytes: sql<number>`coalesce(sum(${files.size}),0)` })
      .from(files)
      .where(and(eq(files.projectId, projectId), isNull(files.clearedAt)))
      .get()?.bytes ?? 0
  );
}
export function insertArchitectureFile(tx: Tx, row: typeof files.$inferInsert) {
  return tx.insert(files).values(row).returning().get();
}
export function architectureProject(tx: Tx, id: number) {
  return tx.select().from(projects).where(eq(projects.id, id)).get();
}
export function architectureMembership(
  tx: Tx,
  projectId: number,
  userId: number
) {
  return (
    tx
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt)
        )
      )
      .get() ?? null
  );
}
export function publishArchitecture(
  tx: Tx,
  row: typeof revisions.$inferInsert,
  keys: string[]
) {
  tx.insert(collections)
    .values({ projectId: row.projectId, version: 0 })
    .onConflictDoNothing()
    .run();
  const changed = tx
    .update(collections)
    .set({ version: row.version })
    .where(
      and(
        eq(collections.projectId, row.projectId),
        eq(collections.version, row.version - 1)
      )
    )
    .run();
  if (changed.changes !== 1) return null;
  for (const key of keys)
    tx.update(files)
      .set({ state: "published" })
      .where(and(eq(files.projectId, row.projectId), eq(files.key, key)))
      .run();
  return tx.insert(revisions).values(row).returning().get();
}
export function abandonArchitectureDraft(
  tx: Tx,
  projectId: number,
  draftId: string,
  actorId: number
) {
  tx.update(files)
    .set({ state: "discarded" })
    .where(
      and(
        eq(files.projectId, projectId),
        eq(files.draftId, draftId),
        eq(files.uploadedBy, actorId),
        eq(files.state, "staged")
      )
    )
    .run();
}
/** Claim one item in a transaction; a published/history file can never be claimed. */
export function claimArchitectureGarbage(tx: Tx, projectId: number, now: Date) {
  const row = tx
    .select()
    .from(files)
    .where(
      and(
        eq(files.projectId, projectId),
        isNull(files.clearedAt),
        or(
          eq(files.state, "discarded"),
          and(eq(files.state, "staged"), lte(files.expiresAt, now))
        )
      )
    )
    .orderBy(asc(files.id))
    .get();
  if (!row) return null;
  // Every published revision is retained. The state transition and commit serialize on the same connection.
  const referenced = tx
    .select()
    .from(revisions)
    .where(eq(revisions.projectId, projectId))
    .all()
    .some(r =>
      [...r.snapshot.system, ...r.snapshot.business].includes(row.key)
    );
  if (referenced) return null;
  tx.update(files)
    .set({ state: "discarded" })
    .where(and(eq(files.id, row.id), ne(files.state, "published")))
    .run();
  return row;
}
export function markArchitectureCleared(tx: Tx, id: number) {
  tx.update(files)
    .set({ clearedAt: new Date() })
    .where(and(eq(files.id, id), eq(files.state, "discarded")))
    .run();
}
