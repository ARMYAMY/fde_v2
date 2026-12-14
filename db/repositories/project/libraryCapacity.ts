import { sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";

// Count a shared storage key once, including the interval between committing a
// purge and verifying physical cleanup. Old rows without keys retain their own size.
export function readLibraryStorageUsage(
  db: AppTransaction | ReturnType<typeof getDb> = getDb()
) {
  return db.get<{
    usedBytes: number;
    fileCount: number;
  }>(sql`WITH allocations(k,n) AS (
    SELECT coalesce(storage_key, 'legacy-row:'||id), coalesce(file_size,0) FROM source_documents
    UNION ALL
    SELECT json_extract(metadata_json,'$.original.storageKey'), coalesce(json_extract(metadata_json,'$.original.fileSize'),0)
    FROM project_events WHERE action_type='library.purged' AND json_extract(metadata_json,'$.cleanup')='pending'
  ) SELECT coalesce(sum(n),0) AS usedBytes, (SELECT count(*) FROM source_documents) AS fileCount
    FROM (SELECT max(n) AS n FROM allocations GROUP BY k)`)!;
}

export function hasPendingLibraryCleanup(tx: AppTransaction, key: string) {
  return !!tx.get(sql`SELECT id FROM project_events WHERE action_type='library.purged'
    AND json_extract(metadata_json,'$.cleanup')='pending'
    AND json_extract(metadata_json,'$.original.storageKey')=${key} LIMIT 1`);
}
