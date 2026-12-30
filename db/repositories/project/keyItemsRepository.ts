import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { projectKeyItems, projects } from "../../schema";
import { getDb } from "../../../api/queries/connection";
import type { ProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";

type Tx = ProjectWriteTransaction;
export function listKeyItemRows(projectId: number, reader: Pick<Tx, "select"> = getDb()) {
  return reader
    .select()
    .from(projectKeyItems)
    .where(
      and(
        eq(projectKeyItems.projectId, projectId),
        isNull(projectKeyItems.deletedAt)
      )
    )
    .orderBy(asc(projectKeyItems.createdAt), asc(projectKeyItems.id))
    .all();
}
export function getKeyItemRow(
  projectId: number,
  key: string,
  tx: Pick<Tx, "select"> = getDb()
) {
  return tx
    .select()
    .from(projectKeyItems)
    .where(
      and(
        eq(projectKeyItems.projectId, projectId),
        eq(projectKeyItems.key, key)
      )
    )
    .get();
}
export function getKeyItemProject(tx: Tx, projectId: number) {
  return tx.select().from(projects).where(eq(projects.id, projectId)).get();
}
export function insertKeyItem(
  tx: Tx,
  input: { projectId: number; key: string; text: string },
  actorId: number,
  now: Date
) {
  return tx
    .insert(projectKeyItems)
    .values({
      ...input,
      initialText: input.text,
      lastOperation: input.key,
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}
export function changeKeyItem(
  tx: Tx,
  input: {
    projectId: number;
    key: string;
    expectedVersion: number;
    operationId: string;
  },
  actorId: number,
  now: Date,
  changes: { text?: string; deletedAt?: Date }
) {
  return tx
    .update(projectKeyItems)
    .set({
      ...changes,
      updatedBy: actorId,
      updatedAt: now,
      lastOperation: input.operationId,
      version: sql`${projectKeyItems.version} + 1`,
    })
    .where(
      and(
        eq(projectKeyItems.projectId, input.projectId),
        eq(projectKeyItems.key, input.key),
        eq(projectKeyItems.version, input.expectedVersion),
        isNull(projectKeyItems.deletedAt)
      )
    )
    .returning()
    .get();
}
