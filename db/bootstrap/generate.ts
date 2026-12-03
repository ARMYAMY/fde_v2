/** Build-time only. Never import this generator from the runtime bootstrap CLI. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "../schema";

export const BASELINE_SOURCE = "dc091a5ff59a8cbfa109c9ec5e78012f2aca3e8c";
const originalSource = "4186721f27fd0f02387857dc857c9f34f61df9ec";
const architectureTables = new Set<unknown>([
  schema.projectArchitectureFiles, schema.projectArchitectureCollections,
  schema.projectArchitectureDrafts, schema.projectArchitectureRevisions,
]);

export async function generateBootstrapBaseline(workspace: string) {
  const empty = await generateSQLiteDrizzleJson({});
  const core = await generateSQLiteDrizzleJson(Object.fromEntries(
    Object.entries(schema).filter(([, value]) => !architectureTables.has(value)),
  ));
  const snapshot = await generateSQLiteDrizzleJson(schema);
  const v3 = structuredClone(snapshot);
  // Regenerate the frozen core and image steps from their original table shapes.
  for (const previous of [core, v3]) {
    for (const name of ["requirements", "project_plan_items"]) {
      const table = previous.tables[name];
      delete table.columns.deleted_at;
      delete table.columns.deleted_by;
      for (const key of Object.keys(table.foreignKeys)) {
        if (table.foreignKeys[key].columnsFrom.includes("deleted_by")) delete table.foreignKeys[key];
      }
    }
  }
  const coreStatements = await generateSQLiteMigration(empty, core);
  const architectureStatements = await generateSQLiteMigration(core, v3);
  const deletionStatements = await generateSQLiteMigration(v3, snapshot);
  const coreSql = [
    "-- FDE SQLite new-database baseline. Generated in isolated CI; review before committing.",
    `-- Initial source: ${originalSource}`,
    ...coreStatements,
  ].join("\n\n").trimEnd() + "\n";
  const architectureSql = architectureStatements.join("\n\n").trimEnd() + "\n";
  const schemaBytes = fs.readFileSync(path.join(workspace, "db/schema.ts"));
  return {
    steps: [
      { file: "baseline.sql", sql: coreSql },
      { file: "project-architecture-images.sql", sql: architectureSql },
      { file: "requirement-task-deletion.sql", sql: deletionStatements.join("\n\n").trimEnd() + "\n" },
    ],
    source: BASELINE_SOURCE,
    schemaSha256: createHash("sha256").update(schemaBytes).digest("hex"),
    tables: Object.values(snapshot.tables).map(table => {
      if (!table || typeof table !== "object" || !("name" in table) || typeof table.name !== "string")
        throw Error("Invalid generated table metadata");
      return table.name;
    }).sort(),
  };
}
