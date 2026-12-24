-- An assignment survives failed file preparation. No project exists until adoption.
CREATE TABLE knowledge_project_reservations (
  project_id INTEGER PRIMARY KEY CHECK (project_id > 0),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  review_id TEXT NOT NULL CHECK (length(review_id) BETWEEN 1 AND 128),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  consumed_at INTEGER,
  UNIQUE (actor_id, request_id)
) WITHOUT ROWID;

-- Changed decisions can use a new request, but only one may create the project.
CREATE UNIQUE INDEX uq_knowledge_project_consumed
  ON knowledge_project_reservations(review_id) WHERE consumed_at IS NOT NULL;

CREATE TABLE knowledge_project_sources (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 128),
  source_version INTEGER NOT NULL CHECK (typeof(source_version) = 'integer' AND source_version > 0),
  digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
  source_document_id INTEGER NOT NULL REFERENCES source_documents(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (project_id, source_id, source_version)
) WITHOUT ROWID;

CREATE INDEX idx_knowledge_project_document ON knowledge_project_sources(source_document_id);
