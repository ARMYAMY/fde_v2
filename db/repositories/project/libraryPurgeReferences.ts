import { hasProjectSourceIn } from "../knowledge-pack/projectMaterials";
import { sql } from "drizzle-orm";
import type { AppTransaction } from "../../../api/queries/connection";

// Some lineage lives in JSON (AI runs) or plain ids (replacement versions)
// rather than foreign keys. An archived/historical consumer still counts.
export function hasLibraryFileEvidence(tx: AppTransaction, id: number) {
  if (hasProjectSourceIn(tx, id)) return true;
  const row = tx.get<{ used: number }>(sql`SELECT
    EXISTS (SELECT 1 FROM project_ai_runs r, json_each(r.source_scope_json) s
      WHERE cast(s.value AS INTEGER)=${id})
    OR EXISTS (SELECT 1 FROM project_ai_candidates WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM evidence_links WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM project_progress_updates WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM project_stakeholders WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM project_risks WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM source_document_extractions WHERE source_document_id=${id})
    OR EXISTS (SELECT 1 FROM source_documents WHERE replaces_source_document_id=${id}
      OR (id=${id} AND replaces_source_document_id IS NOT NULL)) AS used`);
  return !!row?.used;
}

export function libraryFileOwners(
  tx: AppTransaction,
  key: string,
  exceptId: number
) {
  return tx
    .all<{ id: number }>(
      sql`SELECT id FROM source_documents
    WHERE storage_key=${key} AND id<>${exceptId} ORDER BY id`
    )
    .map(row => row.id);
}

export function bindingHistory(tx: AppTransaction, bindingId: number) {
  return tx.get<{ events: number; links: number; newest: number }>(sql`SELECT
    count(DISTINCT e.id) AS events, count(l.id) AS links, coalesce(max(e.id),0) AS newest FROM external_events e
    LEFT JOIN github_event_links l ON l.external_event_id=e.id WHERE e.repository_id=${bindingId}`)!;
}
