import { and, eq, sql } from "drizzle-orm";
import { projectMembers, projects, users } from "../../schema";
import type { ProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";

type Transaction = ProjectWriteTransaction;

export function getCatalogUser(tx: Transaction, userId: number) {
  return tx
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .get();
}

export function getCatalogMember(
  tx: Transaction,
  projectId: number,
  userId: number
) {
  return tx
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        sql`${projectMembers.leftAt} IS NULL`
      )
    )
    .get();
}

export function addCatalogMember(
  tx: Transaction,
  projectId: number,
  userId: number,
  actorId: number
) {
  tx.insert(projectMembers)
    .values({
      projectId,
      userId,
      role: "fde",
      canViewConfidential: 1,
      createdBy: actorId,
    })
    .run();
}

export function updateCatalogMemberAccess(
  tx: Transaction,
  memberId: number,
  role: string,
  now: Date
) {
  tx.update(projectMembers)
    .set({
      role,
      canViewConfidential: 1,
      updatedAt: now,
    })
    .where(eq(projectMembers.id, memberId))
    .run();
}

export function updateCatalogProject(
  tx: Transaction,
  projectId: number,
  expectedVersion: number,
  changes: { ownerUserId?: number; isBlocked?: number },
  now: Date
) {
  return tx
    .update(projects)
    .set({
      ...changes,
      version: sql`${projects.version} + 1`,
      ...(changes.isBlocked !== undefined
        ? {
            memoryRevision: sql`${projects.memoryRevision} + 1`,
            summaryStatus: "stale",
          }
        : {}),
      updatedAt: now,
    })
    .where(
      and(eq(projects.id, projectId), eq(projects.version, expectedVersion))
    )
    .run();
}
