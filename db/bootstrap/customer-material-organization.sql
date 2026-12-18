-- #209: immutable material identity and task input bindings. Offline bootstrap only.
CREATE TABLE customer_visit_material_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  visit_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX visit_material_batch_submission ON customer_visit_material_batches(visit_id, submission_id);
CREATE UNIQUE INDEX visit_material_batch_visit ON customer_visit_material_batches(id, visit_id);
CREATE TABLE customer_visit_material_versions (
  visit_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  material_version INTEGER NOT NULL,
  batch_id INTEGER NOT NULL,
  PRIMARY KEY (visit_id, material_version),
  FOREIGN KEY (batch_id, visit_id) REFERENCES customer_visit_material_batches(id, visit_id) ON DELETE CASCADE,
  FOREIGN KEY (visit_id, material_version) REFERENCES customer_visit_materials(visit_id, version) ON DELETE CASCADE
);
CREATE UNIQUE INDEX visit_material_version_identity ON customer_visit_material_versions(batch_id, visit_id, material_version);
CREATE TABLE customer_visit_material_runs (
  task_id INTEGER PRIMARY KEY NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
  customer_group_id INTEGER NOT NULL REFERENCES customer_groups(id),
  visit_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  material_version INTEGER NOT NULL,
  batch_id INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  requested_by INTEGER NOT NULL REFERENCES users(id),
  FOREIGN KEY (batch_id, visit_id, material_version) REFERENCES customer_visit_material_versions(batch_id, visit_id, material_version)
);
CREATE UNIQUE INDEX visit_material_run_request ON customer_visit_material_runs(requested_by, request_id);
CREATE TABLE customer_visit_analysis_history (
  summary_id INTEGER PRIMARY KEY REFERENCES visit_summaries(id) ON DELETE CASCADE,
  material_version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL
);

-- Only registered material rows have recoverable identity. Never manufacture
-- material versions from transcripts, analysis results or old file names.
-- Existing v1 uses the same visit slug as insertInitialVisitMaterials. Other
-- legacy versions are separate legacy batches; no historical grouping is guessed.
INSERT INTO customer_visit_material_batches(visit_id, submission_id, request_hash, created_by)
SELECT m.visit_id,
  CASE WHEN m.version = 1 THEN c.slug ELSE c.slug || ':material-version:' || m.version END,
  m.request_hash, c.user_id
FROM customer_visit_materials m JOIN customers c ON c.id = m.visit_id
ORDER BY m.visit_id, m.version;
INSERT INTO customer_visit_material_versions(visit_id, material_version, batch_id)
SELECT m.visit_id, m.version, b.id
FROM customer_visit_materials m JOIN customers c ON c.id = m.visit_id
JOIN customer_visit_material_batches b ON b.visit_id = m.visit_id
  AND b.submission_id = CASE WHEN m.version = 1 THEN c.slug ELSE c.slug || ':material-version:' || m.version END
ORDER BY m.visit_id, m.version;
