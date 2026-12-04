CREATE TABLE IF NOT EXISTS customer_visit_analysis_history (
  summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
  material_version INTEGER NOT NULL CHECK (material_version > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json))
);
