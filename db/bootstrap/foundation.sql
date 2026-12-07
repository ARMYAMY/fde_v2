-- New-database foundation only. No customer, project or visit examples.
-- Legacy tools keep their own schema_migrations records; do not mark them as executed here.
CREATE TABLE schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX idx_users_github_id ON users(github_id) WHERE github_id IS NOT NULL;

-- Same seven project stages as migrate-project-catalog.ts, without modifying existing stages.
INSERT INTO stages (name, "order", color, is_default, stage_type) VALUES
  ('产品定位', 1, '#64748b', 0, 'project'),
  ('需求分析', 2, '#64748b', 0, 'project'),
  ('原型设计', 3, '#64748b', 0, 'project'),
  ('程序开发', 4, '#64748b', 0, 'project'),
  ('软件测试', 5, '#64748b', 0, 'project'),
  ('部署上线', 6, '#64748b', 0, 'project'),
  ('持续迭代', 7, '#64748b', 0, 'project');
