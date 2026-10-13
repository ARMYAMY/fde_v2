/** Additive delivery and GitHub integration foundation for project module convergence. */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH =
  process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const MIGRATION_ID = "20261013_project_module_convergence_v1";
const db = new Database(DB_PATH);

const migrate = db.transaction(() => {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE TABLE IF NOT EXISTS delivery_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), version_no TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', owner_user_id INTEGER REFERENCES users(id), planned_release_date TEXT, released_at INTEGER, deployment_environment TEXT, known_issues TEXT, customer_feedback TEXT, acceptance_conclusion TEXT, accepted_at INTEGER, version INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_versions_project_no ON delivery_versions(project_id,version_no);
  CREATE INDEX IF NOT EXISTS idx_delivery_versions_project_status ON delivery_versions(project_id,status,id);
  CREATE TABLE IF NOT EXISTS delivery_artifacts (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), artifact_type TEXT NOT NULL, name TEXT NOT NULL, external_url TEXT, description TEXT, version INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE INDEX IF NOT EXISTS idx_delivery_artifacts_version ON delivery_artifacts(delivery_version_id,id);
  CREATE TABLE IF NOT EXISTS delivery_test_records (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), name TEXT NOT NULL, test_type TEXT NOT NULL DEFAULT 'functional', scope TEXT, environment TEXT, passed_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0, conclusion TEXT, executed_at INTEGER, version INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE INDEX IF NOT EXISTS idx_delivery_tests_version ON delivery_test_records(delivery_version_id,id);
  CREATE TABLE IF NOT EXISTS delivery_requirement_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), requirement_id INTEGER NOT NULL REFERENCES requirements(id), created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_requirement_unique ON delivery_requirement_links(delivery_version_id,requirement_id);
  CREATE INDEX IF NOT EXISTS idx_delivery_requirement_project ON delivery_requirement_links(project_id,requirement_id);
  CREATE TABLE IF NOT EXISTS delivery_decision_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), decision_id INTEGER NOT NULL REFERENCES decisions(id), created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_decision_unique ON delivery_decision_links(delivery_version_id,decision_id);
  CREATE TABLE IF NOT EXISTS delivery_task_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), task_id INTEGER NOT NULL REFERENCES project_plan_items(id), created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_task_unique ON delivery_task_links(delivery_version_id,task_id);
  CREATE TABLE IF NOT EXISTS deployment_records (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_version_id INTEGER NOT NULL REFERENCES delivery_versions(id), environment_type TEXT NOT NULL, environment_name TEXT NOT NULL, deployment_url TEXT, revision TEXT, status TEXT NOT NULL DEFAULT 'deployed', verification_conclusion TEXT, rollback_revision TEXT, deployed_at INTEGER NOT NULL, deployed_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE INDEX IF NOT EXISTS idx_deployment_records_version ON deployment_records(delivery_version_id,deployed_at,id);
  CREATE TABLE IF NOT EXISTS project_repositories (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), provider TEXT NOT NULL DEFAULT 'github', owner TEXT NOT NULL, name TEXT NOT NULL, default_branch TEXT NOT NULL DEFAULT 'main', directory_filter TEXT, status TEXT NOT NULL DEFAULT 'active', last_synced_at INTEGER, last_error TEXT, version INTEGER NOT NULL DEFAULT 0, created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_project_repositories_unique ON project_repositories(project_id,provider,owner,name);
  CREATE TABLE IF NOT EXISTS external_events (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), repository_id INTEGER NOT NULL REFERENCES project_repositories(id), external_id TEXT NOT NULL, event_type TEXT NOT NULL, title TEXT NOT NULL, url TEXT, author TEXT, sha TEXT, occurred_at INTEGER NOT NULL, payload_json TEXT, link_status TEXT NOT NULL DEFAULT 'unmatched', created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_external_events_unique ON external_events(repository_id,external_id);
  CREATE INDEX IF NOT EXISTS idx_external_events_inbox ON external_events(project_id,link_status,id);
  CREATE TABLE IF NOT EXISTS github_event_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), external_event_id INTEGER NOT NULL REFERENCES external_events(id), target_type TEXT NOT NULL, target_id INTEGER NOT NULL, relation_type TEXT NOT NULL DEFAULT 'implements', created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL DEFAULT (unixepoch()));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_github_event_link_unique ON github_event_links(external_event_id,target_type,target_id,relation_type);
  CREATE TABLE IF NOT EXISTS integration_sync_state (id INTEGER PRIMARY KEY AUTOINCREMENT, repository_id INTEGER NOT NULL REFERENCES project_repositories(id), cursor TEXT, status TEXT NOT NULL DEFAULT 'idle', last_error TEXT, last_started_at INTEGER, last_completed_at INTEGER, version INTEGER NOT NULL DEFAULT 0);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_sync_repository ON integration_sync_state(repository_id);
  INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${MIGRATION_ID}');`);
});

try {
  migrate();
  const quickCheck = db.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok")
    throw new Error(`PRAGMA quick_check failed: ${String(quickCheck)}`);
  const foreignKeyErrors = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyErrors.length)
    throw new Error(
      `foreign_key_check found ${foreignKeyErrors.length} error(s)`
    );
  console.log(
    JSON.stringify({
      migrationId: MIGRATION_ID,
      quickCheck: "ok",
      foreignKeyErrors: 0,
    })
  );
} finally {
  db.close();
}
