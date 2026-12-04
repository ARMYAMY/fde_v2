import { and, eq } from "drizzle-orm";
import type { TechStackRow } from "@contracts/projectTechStack";
import type { ProjectActor } from "../../../domain/project/access";
import { projectScope } from "../../../api/repositories/accessScope";
import type { ProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";
import { getDb } from "../../../api/queries/connection";
import { projects, projectTechStacks, projectTechStackOperations } from "../../schema";

type Tx = ProjectWriteTransaction;

// The project scope and the snapshot are read in one SQLite statement.
export function getReadableTechStack(
  actor: ProjectActor,
  projectId: number,
  db: Pick<Tx, "select"> = getDb()
) {
  const result = db.select({
    project: {
      id: projects.id,
      ownerUserId: projects.ownerUserId,
      accessLevel: projects.accessLevel,
      version: projects.version,
    },
    stackVersion: projectTechStacks.version,
    rowsJson: projectTechStacks.rowsJson,
  }).from(projects)
    .leftJoin(projectTechStacks, eq(projectTechStacks.projectId, projects.id))
    .where(and(eq(projects.id, projectId), projectScope(actor)))
    .get();
  if (!result) return null;
  return {
    project: result.project,
    stack: {
      version: result.stackVersion ?? 0,
      rows: result.rowsJson === null ? [] : JSON.parse(result.rowsJson) as TechStackRow[],
    },
  };
}

export function withStackWriteTransaction<T>(work: (tx: Tx) => T): T {
  // Acquire the writer lock before checking access, receipts and the collection version.
  return getDb().transaction(work, { behavior: "immediate" });
}

type OperationKey = Pick<typeof projectTechStackOperations.$inferInsert, "projectId" | "actorId" | "operationId">;

export function getStackOperation(tx: Tx, key: OperationKey) {
  return tx.select().from(projectTechStackOperations).where(and(
    eq(projectTechStackOperations.projectId, key.projectId),
    eq(projectTechStackOperations.actorId, key.actorId),
    eq(projectTechStackOperations.operationId, key.operationId)
  )).get();
}

export function persistStack(tx: Tx, projectId: number, version: number, rowsJson: string) {
  tx.insert(projectTechStacks).values({ projectId, version, rowsJson })
    .onConflictDoUpdate({ target: projectTechStacks.projectId, set: { version, rowsJson } })
    .run();
}

export function recordStackOperation(tx: Tx, receipt: typeof projectTechStackOperations.$inferInsert) {
  tx.insert(projectTechStackOperations).values(receipt).run();
}
