/** Workspace phase 2A: manual project memory foundation. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261010_workspace_memory_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS source_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      customer_group_id INTEGER NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('meeting','note','email_summary','external_link','file','test_report','other')),
      title TEXT NOT NULL,
      summary TEXT,
      content_text TEXT,
      external_url TEXT,
      original_file_name TEXT,
      mime_type TEXT,
      file_size INTEGER,
      file_sha256 TEXT,
      storage_key TEXT,
      visibility TEXT NOT NULL DEFAULT 'members' CHECK (visibility IN ('members')),
      occurred_at INTEGER NOT NULL,
      replaces_source_document_id INTEGER,
      created_by INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (customer_group_id) REFERENCES customer_groups(id),
      FOREIGN KEY (replaces_source_document_id) REFERENCES source_documents(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_source_documents_project_time ON source_documents(project_id,occurred_at,id);
    CREATE INDEX IF NOT EXISTS idx_source_documents_customer ON source_documents(customer_group_id,id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_source_documents_project_hash ON source_documents(project_id,file_sha256)
      WHERE file_sha256 IS NOT NULL;

    CREATE TABLE IF NOT EXISTS project_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      occurred_at INTEGER NOT NULL,
      source_state TEXT NOT NULL DEFAULT 'human',
      target_type TEXT,
      target_id INTEGER,
      unique_key TEXT NOT NULL,
      created_by INTEGER,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_events_unique_key ON project_events(unique_key);
    CREATE INDEX IF NOT EXISTS idx_project_events_timeline ON project_events(project_id,occurred_at,id);
    CREATE INDEX IF NOT EXISTS idx_project_events_type ON project_events(project_id,event_type,id);

    CREATE TABLE IF NOT EXISTS requirements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      customer_statement TEXT,
      business_value TEXT,
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
      status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','confirmed','in_progress','delivered','rejected')),
      owner_user_id INTEGER,
      confirmation_note TEXT,
      confirmed_by INTEGER,
      confirmed_at INTEGER,
      rejection_reason TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (owner_user_id) REFERENCES users(id),
      FOREIGN KEY (confirmed_by) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_requirements_project_code ON requirements(project_id,code);
    CREATE INDEX IF NOT EXISTS idx_requirements_project_status ON requirements(project_id,status,id);

    CREATE TABLE IF NOT EXISTS requirement_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requirement_id INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      changed_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (requirement_id) REFERENCES requirements(id),
      FOREIGN KEY (changed_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_requirement_revisions_number ON requirement_revisions(requirement_id,revision);
    CREATE INDEX IF NOT EXISTS idx_requirement_revisions_requirement ON requirement_revisions(requirement_id,id);

    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      background TEXT,
      problem TEXT,
      final_choice TEXT,
      rationale TEXT,
      status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','confirmed','superseded','cancelled')),
      confirmation_note TEXT,
      confirmed_by INTEGER,
      confirmed_at INTEGER,
      superseded_by_decision_id INTEGER,
      terminal_reason TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (confirmed_by) REFERENCES users(id),
      FOREIGN KEY (superseded_by_decision_id) REFERENCES decisions(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_decisions_project_code ON decisions(project_id,code);
    CREATE INDEX IF NOT EXISTS idx_decisions_project_status ON decisions(project_id,status,id);

    CREATE TABLE IF NOT EXISTS decision_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      decision_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      pros TEXT,
      cons TEXT,
      cost TEXT,
      risk TEXT,
      selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0,1)),
      rejection_reason TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (decision_id) REFERENCES decisions(id)
    );
    CREATE INDEX IF NOT EXISTS idx_decision_options_decision ON decision_options(decision_id,id);

    CREATE TABLE IF NOT EXISTS evidence_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('requirement','decision')),
      entity_id INTEGER NOT NULL,
      source_document_id INTEGER NOT NULL,
      created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (source_document_id) REFERENCES source_documents(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_evidence_links_unique ON evidence_links(entity_type,entity_id,source_document_id);
    CREATE INDEX IF NOT EXISTS idx_evidence_links_project ON evidence_links(project_id,entity_type,entity_id);

    INSERT OR IGNORE INTO project_events (
      project_id,event_type,title,summary,occurred_at,source_state,target_type,target_id,unique_key,created_by
    )
    SELECT project_id,'project_state','项目状态发生变化',reason,created_at,'system','project',project_id,
      'project_state_history:' || id,changed_by
    FROM project_state_history;

    INSERT OR IGNORE INTO schema_migrations (id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length) throw new Error(`foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  const tables = ["source_documents","project_events","requirements","requirement_revisions","decisions","decision_options","evidence_links"];
  const counts = Object.fromEntries(tables.map((table) => [table, (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count]));
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", foreignKeyErrors: 0, counts }));
} finally {
  db.close();
}
