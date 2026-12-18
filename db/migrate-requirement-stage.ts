/** Expand existing business databases without importing browser preferences. */
import Database from "better-sqlite3";
import path from "node:path";
import { REQUIREMENT_STAGES } from "../contracts/requirementStage";

const databasePath = process.env.DATABASE_PATH;
if (!databasePath || !path.isAbsolute(databasePath)) {
  throw Error("Set DATABASE_PATH to an existing database's absolute path");
}
const db = new Database(databasePath, { fileMustExist: true });
const migrationId = "20261203_requirement_stage_v1";

try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    const columns = db.pragma("table_info(requirements)") as {
      name: string; type: string; notnull: number; dflt_value: string | null;
    }[];
    if (columns.length === 0) throw Error("Run the requirements migration first");
    const stage = columns.find(column => column.name === "stage");
    if (stage) {
      if (stage.type.toLowerCase() !== "text" || !stage.notnull || stage.dflt_value !== "'产品定位'") {
        throw Error("Existing requirements.stage column has an incompatible definition");
      }
    } else {
      db.exec("ALTER TABLE requirements ADD COLUMN stage TEXT NOT NULL DEFAULT '产品定位'");
      const planTables = db.prepare(`
        SELECT count(*) FROM sqlite_master WHERE type = 'table'
        AND name IN ('project_plan_items', 'project_task_requirement_links')
      `).pluck().get();
      if (planTables === 1) throw Error("Incomplete project plan schema");
      if (planTables === 2) {
        // Match the old shared view: the very first task decides, even if its phase is missing or custom.
        const stages = REQUIREMENT_STAGES.map(() => "?").join(", ");
        db.prepare(`UPDATE requirements SET stage = COALESCE((
          SELECT CASE WHEN phase.title IN (${stages}) THEN phase.title END
          FROM project_task_requirement_links link
          JOIN project_plan_items task ON task.id = link.task_id
            AND task.project_id = link.project_id AND task.item_type = 'task'
          LEFT JOIN project_plan_items phase ON phase.id = task.parent_id
            AND phase.project_id = task.project_id AND phase.item_type = 'phase'
          WHERE link.requirement_id = requirements.id AND link.project_id = requirements.project_id
          ORDER BY task.id LIMIT 1
        ), '产品定位')`).run(...REQUIREMENT_STAGES);
      }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)").run(migrationId);
    if (db.pragma("quick_check", { simple: true }) !== "ok" || (db.pragma("foreign_key_check") as unknown[]).length) {
      throw Error("Requirement stage migration integrity check failed");
    }
  }).immediate();
  console.log(`Applied ${migrationId}`);
} finally {
  db.close();
}
