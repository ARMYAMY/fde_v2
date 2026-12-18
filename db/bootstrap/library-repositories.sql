CREATE TABLE library_repositories (
  id TEXT PRIMARY KEY NOT NULL,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  binding_id INTEGER UNIQUE REFERENCES project_repositories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  branch TEXT NOT NULL,
  description TEXT NOT NULL,
  maintainer_id INTEGER REFERENCES users(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX library_repositories_project ON library_repositories(project_id);
CREATE TABLE library_repository_receipts (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  record_id TEXT NOT NULL,
  PRIMARY KEY (project_id, actor_id, operation_id)
);
