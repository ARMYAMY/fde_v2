import { createHash } from "node:crypto";
import { getSqliteClient } from "../../../api/queries/connection";

type SearchRow = {
  id: number;
  source_type: string;
  source_id: number;
  title: string;
  content: string;
  raw_only: number;
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function rebuildProjectMemorySearch(projectId: number) {
  const db = getSqliteClient();
  const rows = db
    .prepare(
      `
    SELECT 'project' source_type,p.id source_id,p.name title,coalesce(p.background,'')||' '||coalesce(p.objective,'')||' '||coalesce(p.scope,'')||' '||coalesce(p.current_situation,'') content,0 raw_only FROM projects p WHERE p.id=?
    UNION ALL SELECT 'requirement',id,code||' '||title,coalesce(customer_statement,'')||' '||coalesce(business_value,''),0 FROM requirements WHERE project_id=? AND deleted_at IS NULL AND status IN ('confirmed','in_progress','delivered')
    UNION ALL SELECT 'decision',id,code||' '||title,coalesce(problem,'')||' '||coalesce(final_choice,'')||' '||coalesce(rationale,''),0 FROM decisions WHERE project_id=? AND status='confirmed'
    UNION ALL SELECT 'project_task',id,code||' '||title,coalesce(description,'')||' '||coalesce(expected_outcome,''),0 FROM project_plan_items WHERE project_id=? AND deleted_at IS NULL AND item_type='task'
    UNION ALL SELECT 'risk',id,code||' '||description,coalesce(impact,'')||' '||coalesce(mitigation,''),0 FROM project_risks WHERE project_id=? AND deleted_at IS NULL AND status!='closed'
    UNION ALL SELECT 'stakeholder',id,name,coalesce(title,'')||' '||coalesce(project_role,'')||' '||coalesce(concerns,''),0 FROM project_stakeholders WHERE project_id=? AND archived_at IS NULL
    UNION ALL SELECT 'project_progress',id,title,coalesce(completed_items,'')||' '||coalesce(in_progress_items,'')||' '||coalesce(blockers,'')||' '||coalesce(next_steps,''),0 FROM project_progress_updates WHERE project_id=?
    UNION ALL SELECT 'summary',s.id,'项目摘要',coalesce(s.summary_json,''),0 FROM project_summaries s WHERE s.project_id=? AND s.status='done' AND s.memory_revision=(SELECT max(x.memory_revision) FROM project_summaries x WHERE x.project_id=s.project_id AND x.status='done')
  `
    )
    .all(
      projectId,
      projectId,
      projectId,
      projectId,
      projectId,
      projectId,
      projectId,
      projectId
    ) as SearchRow[];
  const raw = db
    .prepare(
      `SELECT 'source_document' source_type,sd.id source_id,sd.title,coalesce(sde.content_text,'') content,1 raw_only FROM source_documents sd JOIN source_document_extractions sde ON sde.source_document_id=sd.id WHERE sd.project_id=? AND sd.archived_at IS NULL AND sde.status IN ('ready','confirmed') AND sde.version=(SELECT max(x.version) FROM source_document_extractions x WHERE x.source_document_id=sd.id)`
    )
    .all(projectId) as SearchRow[];
  db.transaction(() => {
    const ids = db
      .prepare("SELECT id FROM project_memory_search_chunks WHERE project_id=?")
      .all(projectId) as { id: number }[];
    const delFts = db.prepare(
      "DELETE FROM project_memory_search_fts WHERE rowid=?"
    );
    for (const row of ids) delFts.run(row.id);
    db.prepare(
      "DELETE FROM project_memory_search_chunks WHERE project_id=?"
    ).run(projectId);
    const insert = db.prepare(
      "INSERT INTO project_memory_search_chunks(project_id,source_type,source_id,title,content,raw_only,content_hash,updated_at) VALUES(?,?,?,?,?,?,?,unixepoch())"
    );
    const fts = db.prepare(
      "INSERT INTO project_memory_search_fts(rowid,title,content) VALUES(?,?,?)"
    );
    for (const row of [...rows, ...raw].filter(v => v.content.trim())) {
      const result = insert.run(
        projectId,
        row.source_type,
        row.source_id,
        row.title,
        row.content,
        row.raw_only,
        hash(row.content)
      );
      fts.run(Number(result.lastInsertRowid), row.title, row.content);
    }
  })();
  return { count: rows.length + raw.length };
}

export function searchProjectMemory(
  projectId: number,
  query: string,
  limit: number,
  canReadRaw: boolean
) {
  const db = getSqliteClient();
  const rawFilter = canReadRaw ? "" : " AND c.raw_only=0";
  // Validate live sources in the same query, before ranking/limit. A stale
  // index (including a concurrent rebuild) must not resurrect deleted facts.
  const activeSourceFilter = `
    AND (c.source_type != 'source_document' OR EXISTS (
      SELECT 1 FROM source_documents sd
      WHERE sd.id=c.source_id AND sd.project_id=c.project_id AND sd.archived_at IS NULL
    ))
    AND (c.source_type != 'requirement' OR EXISTS (
      SELECT 1 FROM requirements r
      WHERE r.id=c.source_id AND r.project_id=c.project_id AND r.deleted_at IS NULL
    ))
    AND (c.source_type != 'risk' OR EXISTS (
      SELECT 1 FROM project_risks r WHERE r.id=c.source_id AND r.project_id=c.project_id AND r.deleted_at IS NULL
    ))
    AND (c.source_type != 'project_task' OR EXISTS (
      SELECT 1 FROM project_plan_items t
      WHERE t.id=c.source_id AND t.project_id=c.project_id
        AND t.item_type='task' AND t.deleted_at IS NULL
    ))`;
  const normalized = query.trim();
  if ([...normalized].length >= 3) {
    const match = `"${normalized.replace(/"/g, '""')}"`;
    const rows = db
      .prepare(
        `SELECT c.id,c.source_type sourceType,c.source_id sourceId,c.title,substr(c.content,1,500) excerpt,c.raw_only rawOnly FROM project_memory_search_fts JOIN project_memory_search_chunks c ON c.id=project_memory_search_fts.rowid WHERE project_memory_search_fts MATCH ? AND c.project_id=?${rawFilter}${activeSourceFilter} ORDER BY bm25(project_memory_search_fts,4.0,1.0) LIMIT ?`
      )
      .all(match, projectId, limit);
    if (rows.length) return rows;
  }
  const pattern = `%${normalized.toLowerCase()}%`;
  return db
    .prepare(
      `SELECT c.id,c.source_type sourceType,c.source_id sourceId,c.title,substr(c.content,1,500) excerpt,c.raw_only rawOnly FROM project_memory_search_chunks c WHERE c.project_id=?${rawFilter}${activeSourceFilter} AND (lower(c.title) LIKE ? OR lower(c.content) LIKE ?) ORDER BY c.updated_at DESC,c.id DESC LIMIT ?`
    )
    .all(projectId, pattern, pattern, limit);
}
