CREATE TABLE customer_visit_material_runs (
  visit_id INTEGER NOT NULL,
  material_version INTEGER NOT NULL,
  task_id INTEGER NOT NULL UNIQUE REFERENCES analysis_tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (visit_id, material_version),
  FOREIGN KEY (visit_id, material_version) REFERENCES customer_visit_materials(visit_id, version) ON DELETE CASCADE
);
