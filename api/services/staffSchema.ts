/**
 * FDE 人员库结构自愈（幂等）：历史部署库的 fde_staff / fde_staff_projects 可能停留在
 * migrate_schema.py 的旧结构（如 fde_staff_projects 只有 role，没有 role_in_project /
 * project_content），导致成员详情 getById 直接报 "no such column"。
 * 启动时与连接初始化时补齐当前 schema 需要的列；旧 role 数据回填到 role_in_project。
 */
import type Database from "better-sqlite3";

export const STAFF_SCHEMA_MIGRATION = "20261123_staff_schema_v1";

type ColumnSpec = { name: string; definition: string };

const STAFF_COLUMNS: ColumnSpec[] = [
  { name: "expertise", definition: "TEXT DEFAULT '[]'" },
  { name: "status", definition: "TEXT NOT NULL DEFAULT '在岗'" },
  { name: "entry_date", definition: "TEXT" },
  { name: "remark", definition: "TEXT" },
  { name: "created_at", definition: "INTEGER" },
  { name: "updated_at", definition: "INTEGER" },
];

const STAFF_PROJECT_COLUMNS: ColumnSpec[] = [
  { name: "role_in_project", definition: "TEXT NOT NULL DEFAULT '协助'" },
  { name: "project_content", definition: "TEXT" },
  { name: "status", definition: "TEXT NOT NULL DEFAULT '进行中'" },
  { name: "start_date", definition: "TEXT" },
  { name: "end_date", definition: "TEXT" },
  { name: "created_at", definition: "INTEGER" },
];

function tableColumns(db: Database.Database, table: string): Set<string> {
  return new Set((db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name));
}

function addMissingColumns(db: Database.Database, table: string, columns: ColumnSpec[]): string[] {
  const existing = tableColumns(db, table);
  const added: string[] = [];
  for (const column of columns) {
    if (existing.has(column.name)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column.name} ${column.definition};`);
    added.push(column.name);
  }
  return added;
}

export function migrateStaffSchema(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()))"
  );

  const tables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name)
  );
  // 全新空库交给 drizzle-kit push / 生成 SQL 建表，这里不越权建业务表。
  if (!tables.has("fde_staff") && !tables.has("fde_staff_projects")) return;

  db.transaction(() => {
    if (tables.has("fde_staff")) {
      addMissingColumns(db, "fde_staff", STAFF_COLUMNS);
    }
    if (tables.has("fde_staff_projects")) {
      const added = addMissingColumns(db, "fde_staff_projects", STAFF_PROJECT_COLUMNS);
      // 旧结构用 role 存项目角色；仅在新加列时回填，避免覆盖已有 role_in_project。
      if (added.includes("role_in_project")) {
        const columns = tableColumns(db, "fde_staff_projects");
        if (columns.has("role")) {
          db.exec(`
            UPDATE fde_staff_projects
            SET role_in_project = role
            WHERE role IS NOT NULL AND trim(role) <> ''
          `);
        }
      }
    }
    db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(STAFF_SCHEMA_MIGRATION);
  })();
}
