/** Build-time only. Never import this generator from the runtime bootstrap CLI. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "../schema";

export const BASELINE_SOURCE = "83e67b00eb3f6161b62a7b44f27cbda2ccd0e82b";
const originalSource = "4186721f27fd0f02387857dc857c9f34f61df9ec";
const architectureTables = new Set<unknown>([
  schema.projectArchitectureFiles, schema.projectArchitectureCollections,
  schema.projectArchitectureDrafts, schema.projectArchitectureRevisions,
]);

const techStackTables = new Set<unknown>([schema.projectTechStacks, schema.projectTechStackOperations]);

export async function generateBootstrapBaseline(workspace: string) {
  const empty = await generateSQLiteDrizzleJson({});
  // Keep the shipped core and v3 image steps immutable. Each subsequent
  // Drizzle step is the delta against the schema at the preceding release.
  const stackSchema = Object.entries(schema).filter(([, table]) => table !== schema.customerMasterProfiles);
  const imageSchema = stackSchema.filter(([, table]) => !techStackTables.has(table));
  const core = await generateSQLiteDrizzleJson(Object.fromEntries(
    imageSchema.filter(([, table]) => !architectureTables.has(table)),
  ));
  const withImages = await generateSQLiteDrizzleJson(Object.fromEntries(imageSchema));
  const withStacks = await generateSQLiteDrizzleJson(Object.fromEntries(stackSchema));
  const snapshot = await generateSQLiteDrizzleJson(schema);
  const coreStatements = await generateSQLiteMigration(empty, core);
  const architectureStatements = await generateSQLiteMigration(core, withImages);
  const stackStatements = await generateSQLiteMigration(withImages, withStacks);
  const customerMasterStatements = await generateSQLiteMigration(withStacks, snapshot);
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
      { file: "project-tech-stack.sql", sql: stackStatements.join("\n\n").trimEnd() + "\n" },
      { file: "customer-master-profiles.sql", sql: customerMasterStatements.join("\n\n").trimEnd() + "\n" },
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
