export const accessRequestSchema = `CREATE TABLE access_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  object_type TEXT NOT NULL CHECK (object_type IN ('customer', 'project')),
  object_id INTEGER NOT NULL CHECK (object_id > 0),
  applicant_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  processed_by INTEGER REFERENCES users(id),
  processed_at INTEGER,
  decision_note TEXT,
  represented_owner_id INTEGER REFERENCES users(id)
);
CREATE UNIQUE INDEX idx_access_requests_pending
  ON access_requests(applicant_id, object_type, object_id) WHERE status = 'pending';
CREATE INDEX idx_access_requests_applicant ON access_requests(applicant_id, id);
CREATE INDEX idx_access_requests_object ON access_requests(object_type, object_id, id);
`;
