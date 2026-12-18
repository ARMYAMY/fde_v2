-- #262: append-only ownership of schemas created by legacy application startup.
-- upgradeDatabase checks existing definitions against this exact final shape
-- before executing any statement; IF NOT EXISTS alone is not admission.
CREATE TABLE IF NOT EXISTS openjiuwen_agent_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  quote_id INTEGER,
  contract_id INTEGER,
  channel TEXT NOT NULL DEFAULT 'advice_narrative',
  short_code TEXT NOT NULL,
  status TEXT NOT NULL,
  fallback_kind TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  text_length INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT,
  origin_label TEXT,
  quote_no TEXT,
  contract_no TEXT,
  error_brief TEXT,
  query_brief TEXT,
  source TEXT NOT NULL DEFAULT 'runtime'
);
CREATE INDEX IF NOT EXISTS oj_calls_created_idx ON openjiuwen_agent_calls(created_at_ms);
CREATE INDEX IF NOT EXISTS oj_calls_status_idx ON openjiuwen_agent_calls(status);
CREATE INDEX IF NOT EXISTS oj_calls_channel_idx ON openjiuwen_agent_calls(channel);
CREATE INDEX IF NOT EXISTS oj_calls_source_id_idx ON openjiuwen_agent_calls(source, id DESC);
CREATE TABLE IF NOT EXISTS quote_agent_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  token_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_quote_agent_tokens_user ON quote_agent_tokens(user_id, id DESC);
CREATE TABLE IF NOT EXISTS quote_agent_simulation_limits (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  minute_start INTEGER NOT NULL,
  minute_count INTEGER NOT NULL,
  hour_start INTEGER NOT NULL,
  hour_count INTEGER NOT NULL
);

-- Existing receipts retain their original timestamps. An old audit table must
-- already have completed privacy cleanup; see the upgrade admission check.
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261117_openjiuwen_calls_v1');
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_openjiuwen_calls_v2');
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_openjiuwen_calls_v3');
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261120_openjiuwen_calls_source_idx_v4');
INSERT OR IGNORE INTO schema_migrations(id) VALUES ('20261118_openjiuwen_audit_metadata_v1');
