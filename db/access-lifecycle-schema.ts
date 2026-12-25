export const accessLifecycleSchema = `CREATE TABLE access_object_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  object_type TEXT NOT NULL CHECK (object_type IN ('customer','project')),
  object_id INTEGER NOT NULL CHECK (object_id > 0),
  action TEXT NOT NULL CHECK (action IN ('deleted','restored','reopened')),
  prior_level TEXT CHECK (prior_level IS NULL OR prior_level IN ('internal','restricted','confidential')),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (object_type = 'project' OR (action <> 'reopened' AND prior_level IS NULL))
);
CREATE INDEX idx_access_object_history ON access_object_events(object_type, object_id, id);
CREATE TABLE access_grant_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES access_requests(id),
  action TEXT NOT NULL CHECK (action IN ('suspended','revoked','reinstated')),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_access_grant_history ON access_grant_events(request_id, id);
CREATE TABLE access_member_reviews (
  membership_id INTEGER PRIMARY KEY REFERENCES project_members(id),
  deletion_id INTEGER NOT NULL REFERENCES access_object_events(id),
  decision TEXT CHECK (decision IN ('reinstated','removed')),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at INTEGER,
  CHECK ((decision IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR (decision IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX idx_access_member_deletion ON access_member_reviews(deletion_id, decision);
`;
