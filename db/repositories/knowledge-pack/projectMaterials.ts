import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import type { AppDatabase, AppTransaction } from "../../../api/queries/connection";
import { isLibraryOriginalKey } from "../../../api/core/project/cleanLibraryOriginal";
import { canManageProject } from "../../../domain/project/access";

// Server-only values. #374 hashes the fixed review version, target, decisions
// and source versions together. Neither an ID nor a hash grants access.
export type ProjectReservationKey = {
  actorId: number;
  reviewId: string;
  requestId: string;
  requestHash: string;
};

export type ProjectSourceBinding = {
  actorId: number;
  projectId: number;
  sourceId: string;
  version: number;
  digest: string;
  sourceDocumentId: number;
};

type Authorize = (tx: AppTransaction) => boolean;
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const validRef = (value: string) =>
  typeof value === "string" && value.length > 0 && value.length <= 128 &&
  value === value.trim() && !/\p{Cc}/u.test(value);
const validHash = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "项目预留或原件关联已变化，请先核对采纳回执" });
}

function approvedActor(tx: AppTransaction, actorId: number) {
  if (typeof tx.rollback !== "function" || !validId(actorId))
    throw new TRPCError({ code: "BAD_REQUEST" });
  const actor = tx.get<{ id: number; role: string }>(sql`SELECT id, role FROM users
    WHERE id = ${actorId} AND status = 'approved' AND must_change_password = 0`);
  if (!actor) throw new TRPCError({ code: "FORBIDDEN" });
  return actor;
}

// A restored sequence must cover every issued ID before we prepare files or
// consume a reservation. Only allocating a new ID needs room to increment.
const validProjectSequence = sql`name = 'projects' AND typeof(seq) = 'integer'
  AND seq BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
  AND (SELECT count(*) FROM sqlite_sequence WHERE name = 'projects') = 1
  AND NOT EXISTS (SELECT 1 FROM projects WHERE id > sqlite_sequence.seq)
  AND NOT EXISTS (SELECT 1 FROM knowledge_project_reservations WHERE project_id > sqlite_sequence.seq)`;

function pendingReservation(tx: AppTransaction, key: ProjectReservationKey) {
  if (!validRef(key.reviewId) || !validRef(key.requestId) || !validHash(key.requestHash))
    throw new TRPCError({ code: "BAD_REQUEST" });
  if (tx.get(sql`SELECT 1 FROM knowledge_project_reservations
    WHERE review_id = ${key.reviewId} AND consumed_at IS NOT NULL`)) conflict();
  const row = tx.get<{ id: number; review: string; hash: string }>(sql`
    SELECT project_id AS id, review_id AS review, request_hash AS hash
    FROM knowledge_project_reservations WHERE actor_id = ${key.actorId} AND request_id = ${key.requestId}`);
  if (row && (row.review !== key.reviewId || row.hash !== key.requestHash ||
    tx.get(sql`SELECT 1 FROM projects WHERE id = ${row.id}`) ||
    !tx.get(sql`SELECT 1 FROM sqlite_sequence WHERE ${validProjectSequence}`))) conflict();
  return row?.id;
}

/** Commit a short reservation BEFORE file I/O. Never use MAX(id)+1 or insert a placeholder. */
export function reserveProjectId(db: AppDatabase, key: ProjectReservationKey, authorize: Authorize) {
  if (db.$client.inTransaction) conflict();
  return db.transaction(tx => {
    approvedActor(tx, key.actorId);
    if (authorize(tx) !== true) throw new TRPCError({ code: "FORBIDDEN" });
    const existing = pendingReservation(tx, key);
    if (existing !== undefined) return existing;

    // projects.id uses SQLite AUTOINCREMENT. Ordinary inserts share this high-water
    // mark. sqlite_sequence.name is not unique, and unused tables have no row yet.
    tx.run(sql`INSERT INTO sqlite_sequence(name, seq)
      SELECT 'projects', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'projects')`);
    const next = tx.get<{ id: number }>(sql`UPDATE sqlite_sequence SET seq = seq + 1
      WHERE ${validProjectSequence} AND seq < ${Number.MAX_SAFE_INTEGER}
      RETURNING seq AS id`);
    if (!next || !validId(next.id)) conflict();
    tx.run(sql`INSERT INTO knowledge_project_reservations
      (project_id, actor_id, review_id, request_id, request_hash)
      VALUES (${next.id}, ${key.actorId}, ${key.reviewId}, ${key.requestId}, ${key.requestHash})`);
    return next.id;
  }, { behavior: "immediate" });
}

/** Inside #374's write transaction, after rechecking the review, target and permissions.
 * The callback runs #380's synchronous project creation on this same tx and returns its ID.
 * Propagate all errors to the outer transaction, including later receipt failures. */
export function consumeProjectReservationIn(
  tx: AppTransaction,
  key: ProjectReservationKey,
  target: { projectId: number; customerGroupId: number },
  insert: (id: number) => number
) {
  approvedActor(tx, key.actorId);
  const { projectId, customerGroupId } = target;
  if (!validId(projectId) || !validId(customerGroupId) || pendingReservation(tx, key) !== projectId) conflict();
  if (insert(projectId) !== projectId || !tx.get(sql`SELECT 1 FROM projects
    WHERE id = ${projectId} AND customer_group_id = ${customerGroupId}
      AND owner_user_id = ${key.actorId} AND access_level = 'restricted'`)) conflict();
  const result = tx.run(sql`UPDATE knowledge_project_reservations SET consumed_at = unixepoch()
    WHERE project_id = ${projectId} AND consumed_at IS NULL`);
  if (result.changes !== 1) conflict();
  return projectId;
}

/** #381 validates the immutable source and #380 checks the project version and
 * registers the verified file before binding. Recheck permissions even on reuse. */
export function bindProjectSourceIn(tx: AppTransaction, input: ProjectSourceBinding, authorize: Authorize) {
  const { actorId, projectId, sourceId, version, digest, sourceDocumentId } = input;
  if (!validId(projectId) || !validId(sourceDocumentId) || !validId(version) ||
    !validRef(sourceId) || !validHash(digest)) throw new TRPCError({ code: "BAD_REQUEST" });
  const actor = approvedActor(tx, actorId);
  const project = tx.get<{ ownerUserId: number; accessLevel: string }>(sql`
    SELECT owner_user_id AS ownerUserId, access_level AS accessLevel FROM projects WHERE id = ${projectId}`);
  if (!project || !canManageProject(actor, project) || authorize(tx) !== true)
    throw new TRPCError({ code: "FORBIDDEN" });
  const file = tx.get<{ storageKey: string | null }>(sql`
    SELECT d.storage_key AS storageKey FROM source_documents d
    JOIN projects p ON p.id = d.project_id AND p.customer_group_id = d.customer_group_id
    WHERE d.id = ${sourceDocumentId} AND d.project_id = ${projectId} AND d.source_type = 'file'
      AND d.archived_at IS NULL AND d.file_size > 0 AND d.file_sha256 = ${digest}`);
  if (!file?.storageKey || !file.storageKey.startsWith(projectId + "/") ||
    !isLibraryOriginalKey(file.storageKey)) conflict();

  tx.run(sql`INSERT INTO knowledge_project_sources
    (project_id, source_id, source_version, digest, source_document_id, actor_id)
    VALUES (${projectId}, ${sourceId}, ${version}, ${digest}, ${sourceDocumentId}, ${actorId})
    ON CONFLICT(project_id, source_id, source_version) DO NOTHING`);
  if (!tx.get(sql`SELECT 1 FROM knowledge_project_sources
    WHERE project_id = ${projectId} AND source_id = ${sourceId} AND source_version = ${version}
      AND digest = ${digest} AND source_document_id = ${sourceDocumentId}`)) conflict();
  return sourceDocumentId;
}

/** #380 checks this before irreversible purge, including archived documents. */
export function hasProjectSourceIn(tx: AppTransaction, sourceDocumentId: number) {
  return !!tx.get(sql`SELECT 1 FROM knowledge_project_sources
    WHERE source_document_id = ${sourceDocumentId} LIMIT 1`);
}
