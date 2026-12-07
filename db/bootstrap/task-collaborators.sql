CREATE TABLE IF NOT EXISTS project_task_collaborators (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  task_id INTEGER NOT NULL REFERENCES project_plan_items(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_task_collaborator_unique
  ON project_task_collaborators(task_id, user_id);
CREATE INDEX IF NOT EXISTS idx_project_task_collaborator_project
  ON project_task_collaborators(project_id, task_id);
