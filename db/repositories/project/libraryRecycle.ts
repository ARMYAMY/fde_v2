import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectEvents } from "../../schema";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import { createRecycleFileStore } from "./libraryRecycleFiles";
import { createRecycleRepositoryStore } from "./libraryRecycleRepositories";
import type { RecycledEntry, RecycleList } from "../../../contracts/projectLibraryRecycle";

export function recycleOperations(tx: AppTransaction, projectId: number) {
  return {
    access: createRiskAccessReader(tx),
    files: createRecycleFileStore(tx, projectId),
    repositories: createRecycleRepositoryStore(tx, projectId),
    receipt(uniqueKey: string) {
      return tx.select().from(projectEvents).where(and(eq(projectEvents.projectId,projectId),
        eq(projectEvents.uniqueKey,uniqueKey))).get();
    },
    latest(batchKey: string) {
      return tx.select().from(projectEvents).where(and(eq(projectEvents.projectId,projectId),
        eq(projectEvents.batchKey,batchKey))).orderBy(desc(projectEvents.id)).limit(1).get();
    },
    list(input: RecycleList, showBindings: boolean) {
      // idx_project_events_type narrows the history; idx_project_events_batch resolves the latest transition.
      const rows = tx.all<RecycledEntry>(sql`SELECT json_extract(e.metadata_json,'$.kind') AS kind,
        json_extract(e.metadata_json,'$.id') AS id, json_extract(e.metadata_json,'$.name') AS name,
        json_extract(e.metadata_json,'$.version') AS version,
        strftime('%Y-%m-%dT%H:%M:%SZ',e.occurred_at,'unixepoch') AS deletedAt,
        e.created_by AS deletedBy, coalesce(nullif(u.display_name,''),u.username,'原项目成员') AS deletedByName
        FROM project_events e LEFT JOIN users u ON u.id=e.created_by
        WHERE e.project_id=${projectId} AND e.event_type='library_recycle' AND e.action_type='library.recycled'
        AND e.id=(SELECT newest.id FROM project_events newest
          WHERE newest.project_id=e.project_id AND newest.batch_key=e.batch_key ORDER BY newest.id DESC LIMIT 1)
        ORDER BY e.occurred_at DESC,e.id DESC`);
      const search = input.search?.toLowerCase();
      return rows.filter(row => (!input.kind || row.kind === input.kind) &&
        (showBindings || !row.id.startsWith("github:")) &&
        (!search || row.name.toLowerCase().includes(search)));
    },
    record: (input: Parameters<typeof writeMemoryChange>[1]) => writeMemoryChange(tx,input),
  };
}
export type RecycleStore = ReturnType<typeof recycleOperations>;
export function libraryRecycleTransaction<T>(projectId: number, write: boolean, work: (store: RecycleStore) => T) {
  return getDb().transaction(tx => work(recycleOperations(tx,projectId)), {behavior: write ? "immediate" : "deferred"});
}
