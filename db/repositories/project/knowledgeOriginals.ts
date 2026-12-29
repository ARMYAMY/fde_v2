import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { sourceDocuments } from "../../schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import type { ProjectKnowledgeInput } from "../../../contracts/projectKnowledge";
import { canEditProject, canManageProject, type ProjectActor } from "../../../domain/project/access";
import { bindProjectSourceIn, type ProjectReservationKey } from "../knowledge-pack/projectMaterials";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import { registerOriginalIn, type UploadRow } from "./libraryUpload";

export type OriginalTarget = {
  key: ProjectReservationKey;
  projectId: number;
  target: ProjectKnowledgeInput["target"];
  customerGroupId?: number;
};
export type PreparedFile = {
  row: UploadRow;
  storageKey: string;
  fileSize: number;
  fileSha256: string;
  existing?: { id: number; version: number };
};

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "项目或原件已发生变化，请重新核对" });
}

// No I/O or project creation in this short read. #374 has already reserved new IDs.
// #382 verifies and consumes the exact same reservation under the final write lock.
export function inspectOriginalTarget(
  context: OriginalTarget, digest: string, authorize: (tx: AppTransaction) => boolean
) {
  const db = getDb();
  if (db.$client.inTransaction) conflict();
  return db.transaction(tx => {
    const { target, key, projectId, customerGroupId } = context;
    const access = createRiskAccessReader(tx);
    const actor = access.getAccount(key.actorId);
    if (!actor || actor.status !== "approved" || actor.mustChangePassword || authorize(tx) !== true)
      throw new TRPCError({ code: "FORBIDDEN" });
    if (target.kind === "new") {
      if (!tx.get(sql`SELECT 1 FROM knowledge_project_reservations r
        WHERE r.project_id = ${projectId} AND r.actor_id = ${actor.id} AND r.review_id = ${key.reviewId}
          AND r.request_id = ${key.requestId} AND r.request_hash = ${key.requestHash} AND r.consumed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id)
          AND NOT EXISTS (SELECT 1 FROM knowledge_project_reservations c
            WHERE c.review_id = r.review_id AND c.consumed_at IS NOT NULL)`)) conflict();
      return undefined;
    }
    const project = access.getReadableProject(actor, projectId);
    if (target.id !== projectId || !project || project.customerGroupId !== customerGroupId ||
        !canManageProject(actor, project) ||
        !canEditProject(actor, project, access.getMembership(projectId, actor.id) ?? null))
      throw new TRPCError({ code: "FORBIDDEN" });
    if (project.version !== target.version) conflict();
    return tx.select().from(sourceDocuments).where(and(eq(sourceDocuments.projectId, projectId),
      eq(sourceDocuments.fileSha256, digest))).get();
  });
}

export function originalStillOwned(storageKey: string) {
  const db = getDb();
  if (db.$client.inTransaction) return true;
  return !!db.select({ id: sourceDocuments.id }).from(sourceDocuments)
    .where(eq(sourceDocuments.storageKey, storageKey)).get();
}

export function attachOriginalIn(
  tx: AppTransaction, actor: ProjectActor, projectVersion: number,
  source: ProjectKnowledgeInput["sourceRefs"][number], file: PreparedFile,
  operation: string, authorize: (tx: AppTransaction) => boolean
) {
  if (!authorize(tx)) throw new TRPCError({ code: "FORBIDDEN" });
  const projectId = file.row.projectId;
  const project = createRiskAccessReader(tx).getReadableProject(actor, projectId);
  if (!project || !canManageProject(actor, project)) throw new TRPCError({ code: "FORBIDDEN" });
  if (project.version !== projectVersion) conflict();
  const result = registerOriginalIn(tx, actor, file.row, projectVersion, file.storageKey, operation);
  const doc = result.item;
  if (doc.storageKey !== file.storageKey || doc.fileSize !== file.fileSize ||
      doc.fileSha256 !== source.digest || doc.customerGroupId !== project.customerGroupId ||
      (file.existing && (!result.duplicate || doc.id !== file.existing.id ||
        doc.version !== file.existing.version))) conflict();
  bindProjectSourceIn(tx, {
    actorId: actor.id, projectId, sourceDocumentId: doc.id,
    sourceId: source.sourceId, version: source.version, digest: source.digest,
  }, authorize);
  return { id: doc.id, version: doc.version, projectVersion: result.projectVersion };
}
