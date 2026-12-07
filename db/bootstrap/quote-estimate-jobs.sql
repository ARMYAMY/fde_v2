-- Final schema used by dbOf() in api/services/quoteEstimateJobs.ts.
-- On a fresh database there are no legacy rows to backfill.
CREATE TABLE quote_estimate_jobs (
  user_id INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL,
  result_json TEXT,
  error TEXT,
  clarification_questions TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  lane TEXT NOT NULL DEFAULT 'slow',
  started_at INTEGER,
  first_token_at INTEGER,
  finished_at INTEGER,
  partial_json TEXT,
  progress_text TEXT NOT NULL DEFAULT '',
  stage TEXT,
  task_kind TEXT,
  task_scope TEXT,
  attachment_name TEXT,
  fallback_until INTEGER,
  fallback_model INTEGER NOT NULL DEFAULT 0,
  fallback_agent_request_id TEXT,
  PRIMARY KEY (user_id, request_id)
);

CREATE INDEX idx_quote_estimate_jobs_active ON quote_estimate_jobs(status, updated_at);
CREATE INDEX idx_quote_jobs_scope ON quote_estimate_jobs(user_id, task_scope, created_at DESC);
CREATE INDEX idx_quote_jobs_lane_queue ON quote_estimate_jobs(status, lane, created_at);
CREATE INDEX idx_quote_jobs_retention ON quote_estimate_jobs(updated_at) WHERE status NOT IN ('queued','running');
