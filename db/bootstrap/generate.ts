/** Build-time only. Never import this generator from the runtime bootstrap CLI. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "../schema";

export const BASELINE_SOURCE = "92d7fc1ec2e741c9cf591a4c379ebaa514161e8c";

export async function generateBootstrapBaseline(workspace: string) {
  const empty = await generateSQLiteDrizzleJson({});
  const snapshot = await generateSQLiteDrizzleJson(schema);
  const statements = await generateSQLiteMigration(empty, snapshot);
  const sql = [
    "-- FDE SQLite new-database baseline. Generated in isolated CI; review before committing.",
    `-- Initial source: ${BASELINE_SOURCE}`,
    ...statements,
    "",
  ].join("\n\n").trimEnd() + "\n";
  const schemaBytes = fs.readFileSync(path.join(workspace, "db/schema.ts"));
  return {
    sql,
    source: BASELINE_SOURCE,
    schemaSha256: createHash("sha256").update(schemaBytes).digest("hex"),
    sqlSha256: createHash("sha256").update(sql).digest("hex"),
    tables: Object.values(snapshot.tables).map(table => {
      if (!table || typeof table !== "object" || !("name" in table) || typeof table.name !== "string")
        throw Error("Invalid generated table metadata");
      return table.name;
    }).sort(),
  };
}
