import { activeLibraryRepository } from "./libraryRepositoryScope";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import type { RepositoryInput } from "../../../contracts/projectLibraryRepositories";

export type LibraryEntry = Pick<RepositoryInput, "name" | "url" | "branch" | "maintainerId" | "description"> & {
  id: string; maintainer: string; version: number; createdAt: string; updatedAt: string;
  createdBy: number; updatedBy: number;
};

export function readLibraryEntries(tx: AppTransaction, projectId: number, showBindings: boolean, recycledTarget?: string) {
  // Only the lifecycle transaction can request the exact row outside the active set.
  const scope = (id: ReturnType<typeof sql>) => recycledTarget !== undefined
    ? sql`AND ${id} = ${recycledTarget}`
    : sql`AND ${activeLibraryRepository(projectId, id)}`;
  const links = tx.all<LibraryEntry>(sql`SELECT r.id, r.name, r.url, r.branch, r.description,
    r.maintainer_id AS maintainerId, coalesce(u.display_name,u.username,'') AS maintainer,
    r.version, r.created_at AS createdAt, r.updated_at AS updatedAt,
    r.created_by AS createdBy, r.updated_by AS updatedBy
    FROM library_repositories r LEFT JOIN users u ON u.id=r.maintainer_id
    WHERE r.project_id=${projectId} AND r.binding_id IS NULL
      ${scope(sql`r.id`)}`);
  if (!showBindings) return links;
  return links.concat(tx.all<LibraryEntry>(sql`SELECT 'github:'||b.id AS id,
    coalesce(r.name,b.name) AS name, 'https://github.com/'||b.owner||'/'||b.name AS url,
    b.default_branch AS branch, coalesce(r.description,'') AS description,
    r.maintainer_id AS maintainerId, coalesce(u.display_name,u.username,'') AS maintainer,
    (coalesce(r.version,0) + b.version) AS version, strftime('%Y-%m-%dT%H:%M:%SZ',b.created_at,'unixepoch') AS createdAt,
    coalesce(r.updated_at,strftime('%Y-%m-%dT%H:%M:%SZ',b.updated_at,'unixepoch')) AS updatedAt,
    b.created_by AS createdBy, coalesce(r.updated_by,b.created_by) AS updatedBy
    FROM project_repositories b LEFT JOIN library_repositories r ON r.binding_id=b.id AND r.project_id=b.project_id
    LEFT JOIN users u ON u.id=r.maintainer_id
    WHERE b.project_id=${projectId} AND b.provider='github' AND b.status='active'
      ${scope(sql`('github:' || b.id)`)}`));
}

function operations(tx: AppTransaction, projectId: number) {
  return {
    access: createRiskAccessReader(tx),
    entries: (showBindings: boolean) => readLibraryEntries(tx, projectId, showBindings),
    recordChange: (change: Parameters<typeof writeMemoryChange>[1]) => writeMemoryChange(tx, change),
    receipt(actorId: number, operationId: string) {
      return tx.get<{fingerprint: string; recordId: string}>(sql`SELECT fingerprint,record_id AS recordId FROM library_repository_receipts
        WHERE project_id=${projectId} AND actor_id=${actorId} AND operation_id=${operationId}`);
    },
    save(id: string, input: RepositoryInput, actor: number, fingerprint: string) {
      const now = new Date().toISOString();
      const binding = id.startsWith("github:") ? Number(id.slice(7)) : null;
      tx.run(sql`INSERT INTO library_repositories
        (id,project_id,binding_id,name,url,branch,description,maintainer_id,created_by,updated_by,created_at,updated_at,version)
        VALUES (${id},${projectId},${binding},${input.name},${input.url},${input.branch},${input.description},
        ${input.maintainerId},${actor},${actor},${now},${now},1)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,branch=excluded.branch,
        description=excluded.description,maintainer_id=excluded.maintainer_id,updated_by=excluded.updated_by,
        updated_at=excluded.updated_at,version=library_repositories.version+1`);
      tx.run(sql`INSERT INTO library_repository_receipts(project_id,actor_id,operation_id,fingerprint,record_id)
        VALUES(${projectId},${actor},${input.operationId},${fingerprint},${id})`);
    },
  };
}

export function withLibraryRepositories<T>(projectId: number, write: boolean, work: (store: ReturnType<typeof operations>) => T) {
  return getDb().transaction(tx => work(operations(tx, projectId)), { behavior: write ? "immediate" : "deferred" });
}
