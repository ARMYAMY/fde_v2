CREATE TABLE customer_visit_materials (
  visit_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  file_name TEXT,
  participants TEXT,
  request_hash TEXT NOT NULL,
  PRIMARY KEY (visit_id, version)
);
