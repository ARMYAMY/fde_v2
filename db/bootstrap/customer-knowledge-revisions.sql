-- #379 / #382: append only facts explicitly accepted by a reviewer. No legacy backfill.
-- BostadenGit #384, d087da07bcaffbb1c2ef8e7095864692086b0aca.
-- The application checks the previous revision, authorizations and fixed visit
-- versions inside the adoption transaction. The database guards the stored shape.
CREATE TABLE customer_knowledge_revisions (
  customer_group_id INTEGER NOT NULL REFERENCES customer_groups(id),
  field_key TEXT NOT NULL CHECK (field_key IN ('overview','profile','need','contact','pain','poc','talk')),
  item_id TEXT NOT NULL CHECK (length(trim(item_id)) BETWEEN 1 AND 160),
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision > 0),
  operation TEXT NOT NULL CHECK (operation IN ('create','update','addEvidence','remove')),
  value TEXT,
  sources TEXT NOT NULL CHECK (CASE WHEN typeof(sources) = 'text' AND json_valid(sources)
    THEN json_type(sources) = 'array' AND json_array_length(sources) > 0 ELSE 0 END),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  confirmed_at INTEGER NOT NULL CHECK (typeof(confirmed_at) = 'integer' AND confirmed_at > 0),
  review_id TEXT NOT NULL CHECK (length(review_id) BETWEEN 1 AND 128 AND length(trim(review_id)) > 0),
  candidate_key TEXT NOT NULL CHECK (length(trim(candidate_key)) BETWEEN 1 AND 160),
  PRIMARY KEY (customer_group_id, field_key, item_id, revision),
  CHECK ((field_key IN ('overview','profile')) = (item_id = 'main')),
  CHECK ((operation = 'create') = (revision = 1)),
  CHECK ((operation = 'remove' AND value IS NULL)
      OR (operation <> 'remove' AND typeof(value) = 'text'
          AND length(trim(value, char(9,10,11,12,13,32))) BETWEEN 1 AND 5000))
);

CREATE UNIQUE INDEX customer_fact_candidate ON customer_knowledge_revisions(review_id, candidate_key);
