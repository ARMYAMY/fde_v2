-- New empty-database AI runtime structures. No credentials, configuration rows or business data.
-- Preserve prior bootstrap steps. DDL copied from the existing runtime migrations below.

-- Source: db/openjiuwen-config-schema.ts
CREATE TABLE IF NOT EXISTS openjiuwen_configs (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)) DEFAULT 0,
  encrypted_key TEXT,
  nonce TEXT,
  auth_tag TEXT,
  auth_base TEXT,
  realm TEXT,
  client_id TEXT,
  gateway TEXT,
  workspace_id TEXT,
  agent_shortcode TEXT,
  contract_shortcode TEXT,
  routes_json TEXT,
  knowledge_id TEXT,
  knowledge_targets_json TEXT,
  memory_repository_id TEXT,
  memory_targets_json TEXT,
  memory_agent_short_code TEXT,
  memory_bridge_url TEXT,
  memory_bridge_token_encrypted TEXT,
  memory_bridge_token_nonce TEXT,
  memory_bridge_token_tag TEXT,
  checks_json TEXT,
  checked_at INTEGER,
  updated_by INTEGER,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261117_openjiuwen_config_v1');
CREATE INDEX IF NOT EXISTS oj_config_version_idx ON openjiuwen_configs(version);
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261119_openjiuwen_routes_v1');

-- Source: db/ai-endpoint-schema.ts
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS ai_model_endpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  base_url TEXT,
  encrypted_key TEXT NOT NULL,
  nonce TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  model TEXT,
  fallback_model TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  checks_json TEXT,
  checked_at INTEGER,
  updated_by INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_model_endpoints_priority
  ON ai_model_endpoints(priority, id);
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261124_ai_model_endpoints_v1');

-- Source: db/openjiuwen-kb-schema.ts
CREATE TABLE IF NOT EXISTS openjiuwen_kb_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_key TEXT NOT NULL,
  source_type TEXT NOT NULL,
  quote_id INTEGER,
  revision_no INTEGER,
  contract_id INTEGER,
  quote_no TEXT,
  contract_no TEXT,
  title TEXT NOT NULL,
  customer_name TEXT,
  customer_group_id INTEGER,
  customer_alias TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  amount_band_label TEXT NOT NULL,
  amount_band_min_cents INTEGER NOT NULL DEFAULT 0,
  amount_band_max_cents INTEGER NOT NULL DEFAULT 0,
  occurred_at_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  body TEXT NOT NULL,
  metadata_json TEXT,
  embedding_model TEXT NOT NULL,
  embedding_dim INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  synced_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_docs_key ON openjiuwen_kb_docs(doc_key);
CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_quote ON openjiuwen_kb_docs(quote_id, revision_no);
CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_contract ON openjiuwen_kb_docs(contract_id);
CREATE INDEX IF NOT EXISTS idx_oj_kb_docs_customer ON openjiuwen_kb_docs(customer_group_id);

CREATE TABLE IF NOT EXISTS openjiuwen_kb_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  doc_key TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  embedding_json TEXT NOT NULL,
  embedding_norm REAL NOT NULL,
  source_type TEXT NOT NULL,
  customer_group_id INTEGER,
  customer_alias TEXT NOT NULL,
  quote_id INTEGER,
  contract_id INTEGER,
  status TEXT NOT NULL DEFAULT 'unknown',
  amount_band_label TEXT NOT NULL,
  amount_band_min_cents INTEGER NOT NULL DEFAULT 0,
  amount_band_max_cents INTEGER NOT NULL DEFAULT 0,
  occurred_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_chunks_doc_index ON openjiuwen_kb_chunks(doc_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_oj_kb_chunks_doc ON openjiuwen_kb_chunks(doc_key);
CREATE INDEX IF NOT EXISTS idx_oj_kb_chunks_customer ON openjiuwen_kb_chunks(customer_group_id, occurred_at_ms);

CREATE TABLE IF NOT EXISTS openjiuwen_kb_sync_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_key TEXT NOT NULL,
  source_type TEXT NOT NULL,
  quote_id INTEGER,
  revision_no INTEGER,
  contract_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_oj_kb_jobs_key ON openjiuwen_kb_sync_jobs(job_key);
CREATE INDEX IF NOT EXISTS idx_oj_kb_jobs_status ON openjiuwen_kb_sync_jobs(status, next_attempt_at_ms);

CREATE TABLE IF NOT EXISTS openjiuwen_kb_sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_openjiuwen_kb_v1');

-- Source: db/openjiuwen-memory-schema.ts
CREATE TABLE IF NOT EXISTS openjiuwen_memory_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_key TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL,
  quote_id INTEGER,
  contract_id INTEGER,
  revision_no INTEGER,
  trigger_status TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
  memory_repository_id TEXT,
  memory_agent_short_code TEXT,
  request_id TEXT,
  response_brief TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oj_memory_jobs_status_idx ON openjiuwen_memory_jobs(status, next_attempt_at_ms);
CREATE INDEX IF NOT EXISTS oj_memory_jobs_quote_idx ON openjiuwen_memory_jobs(quote_id, revision_no);
CREATE INDEX IF NOT EXISTS oj_memory_jobs_contract_idx ON openjiuwen_memory_jobs(contract_id);
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261120_openjiuwen_memory_v1');
