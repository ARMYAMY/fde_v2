/** Workspace AI project memory: additive extraction, candidate, risk and summary tables. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261012_workspace_ai_memory_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE TABLE IF NOT EXISTS source_document_extractions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source_document_id INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending', parser_type TEXT NOT NULL, parser_version TEXT NOT NULL, file_sha256 TEXT,
      content_text TEXT, locator_json TEXT, confidence INTEGER, page_count INTEGER, sheet_names_json TEXT,
      character_count INTEGER NOT NULL DEFAULT 0, requires_review INTEGER NOT NULL DEFAULT 0,
      reviewed_by INTEGER, reviewed_at INTEGER, error_code TEXT, error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(source_document_id) REFERENCES source_documents(id), FOREIGN KEY(reviewed_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_source_extractions_version ON source_document_extractions(source_document_id,version);
    CREATE INDEX IF NOT EXISTS idx_source_extractions_status ON source_document_extractions(status,id);
    CREATE TABLE IF NOT EXISTS project_ai_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      source_scope_json TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL, input_hash TEXT NOT NULL,
      created_by INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(project_id) REFERENCES projects(id), FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_ai_runs_input ON project_ai_runs(project_id,input_hash,prompt_version);
    CREATE INDEX IF NOT EXISTS idx_project_ai_runs_status ON project_ai_runs(project_id,status,id);
    CREATE TABLE IF NOT EXISTS project_ai_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, ai_run_id INTEGER NOT NULL,
      candidate_type TEXT NOT NULL, payload_version INTEGER NOT NULL DEFAULT 1, payload_json TEXT NOT NULL,
      source_document_id INTEGER NOT NULL, evidence_quote TEXT NOT NULL, evidence_locator_json TEXT NOT NULL,
      duplicate_of_type TEXT, duplicate_of_id INTEGER, dedupe_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      target_mode TEXT, accepted_entity_type TEXT, accepted_entity_id INTEGER, reviewed_by INTEGER, reviewed_at INTEGER,
      review_reason TEXT, version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), FOREIGN KEY(project_id) REFERENCES projects(id),
      FOREIGN KEY(ai_run_id) REFERENCES project_ai_runs(id), FOREIGN KEY(source_document_id) REFERENCES source_documents(id),
      FOREIGN KEY(reviewed_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_ai_candidates_dedupe ON project_ai_candidates(dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_project_ai_candidates_inbox ON project_ai_candidates(project_id,status,candidate_type,id);
    CREATE TABLE IF NOT EXISTS project_stakeholders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, name TEXT NOT NULL, title TEXT, project_role TEXT,
      concerns TEXT, influence TEXT NOT NULL DEFAULT 'medium', attitude TEXT NOT NULL DEFAULT 'neutral', last_interaction_at INTEGER,
      source_document_id INTEGER, version INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(project_id) REFERENCES projects(id), FOREIGN KEY(source_document_id) REFERENCES source_documents(id),
      FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_stakeholders_project ON project_stakeholders(project_id,archived_at,id);
    CREATE TABLE IF NOT EXISTS project_risks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, code TEXT NOT NULL, description TEXT NOT NULL,
      impact TEXT, likelihood TEXT NOT NULL DEFAULT 'medium', mitigation TEXT, owner_user_id INTEGER, status TEXT NOT NULL DEFAULT 'open',
      source_document_id INTEGER, version INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY(project_id) REFERENCES projects(id), FOREIGN KEY(owner_user_id) REFERENCES users(id),
      FOREIGN KEY(source_document_id) REFERENCES source_documents(id), FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_risks_code ON project_risks(project_id,code);
    CREATE INDEX IF NOT EXISTS idx_project_risks_status ON project_risks(project_id,status,id);
    CREATE TABLE IF NOT EXISTS project_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, memory_revision INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', summary_json TEXT, evidence_json TEXT, model TEXT NOT NULL,
      prompt_version TEXT NOT NULL, error_message TEXT, created_by INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      completed_at INTEGER, FOREIGN KEY(project_id) REFERENCES projects(id), FOREIGN KEY(created_by) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_summaries_revision ON project_summaries(project_id,memory_revision);
    CREATE INDEX IF NOT EXISTS idx_project_summaries_status ON project_summaries(project_id,status,id);
    CREATE TABLE IF NOT EXISTS project_memory_search_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL,
      title TEXT NOT NULL, content TEXT NOT NULL, raw_only INTEGER NOT NULL DEFAULT 0, content_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), FOREIGN KEY(project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_memory_search_project ON project_memory_search_chunks(project_id,raw_only,id);
    CREATE VIRTUAL TABLE IF NOT EXISTS project_memory_search_fts USING fts5(title,content,tokenize='trigram');
    INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');
  `);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length) throw new Error(`foreign_key_check found ${foreignKeyErrors.length} error(s)`);
  console.log(JSON.stringify({ migrationId: MIGRATION_ID, quickCheck: "ok", foreignKeyErrors: 0 }));
} finally { db.close(); }
