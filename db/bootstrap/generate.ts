/** Build-time only. Never import this generator from the runtime bootstrap CLI. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "../schema";
import { accessRequestSchema } from "../access-request-schema";
import * as riskImageSchema from "../project-risk-images-schema";

export const BASELINE_SOURCE = "1db79ccfcf65e487e0d6346c5a5617ac3e042b21";
const originalSource = "4186721f27fd0f02387857dc857c9f34f61df9ec";
const architectureTables = new Set<unknown>([
  schema.projectArchitectureFiles, schema.projectArchitectureCollections,
  schema.projectArchitectureDrafts, schema.projectArchitectureRevisions,
]);

const techStackTables = new Set<unknown>([schema.projectTechStacks, schema.projectTechStackOperations]);

type BootstrapSnapshot = Awaited<ReturnType<typeof generateSQLiteDrizzleJson>>;
function withoutRiskDeletion(snapshot: BootstrapSnapshot): BootstrapSnapshot {
  const previous = structuredClone(snapshot);
  delete previous.tables.source_documents.columns.material_stage;
  const risk = previous.tables.project_risks;
  if (risk) {
    delete risk.columns.deleted_at;
    delete risk.columns.deleted_by;
    for (const key of Object.keys(risk.foreignKeys)) {
      if (risk.foreignKeys[key].columnsFrom.includes("deleted_by")) delete risk.foreignKeys[key];
    }
  }
  return previous;
}

export async function generateBootstrapBaseline(workspace: string) {
  const empty = await generateSQLiteDrizzleJson({});
  const withUploadStage = await generateSQLiteDrizzleJson({ ...schema, ...riskImageSchema });
  const currentRiskDeletion = structuredClone(withUploadStage);
  delete currentRiskDeletion.tables.source_documents.columns.material_stage;
  // Keep the shipped core, v3 images and v4 tech stack steps immutable. Each subsequent
  // Drizzle step is the delta against the schema at the preceding release.
  const taskSchema = Object.entries(schema).filter(([, table]) => table !== schema.projectRiskCollaborators);
  const customerSchema = taskSchema.filter(([, table]) => table !== schema.projectTaskCollaborators);
  const stageSchema = customerSchema.filter(([, table]) => table !== schema.customerMasterProfiles);
  const imageSchema = stageSchema.filter(([, table]) => !techStackTables.has(table));
  const core = withoutRiskDeletion(await generateSQLiteDrizzleJson(Object.fromEntries(
    imageSchema.filter(([, table]) => !architectureTables.has(table)),
  )));
  const withImages = withoutRiskDeletion(await generateSQLiteDrizzleJson(Object.fromEntries(imageSchema)));
  const snapshot = withoutRiskDeletion(await generateSQLiteDrizzleJson(schema));
  const withRiskImages = withoutRiskDeletion(await generateSQLiteDrizzleJson({ ...schema, ...riskImageSchema }));
  const withDeletion = withoutRiskDeletion(await generateSQLiteDrizzleJson(Object.fromEntries(stageSchema)));
  const withTechStacks = structuredClone(withDeletion);
  const withStages = structuredClone(withDeletion);
  for (const previous of [core, withImages, withTechStacks]) delete previous.tables.requirements.columns.stage;
  // Regenerate the frozen core, image and tech stack steps from their original table shapes.
  for (const previous of [core, withImages, withTechStacks, withStages]) {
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
  const architectureStatements = await generateSQLiteMigration(core, withImages);
  const stackStatements = await generateSQLiteMigration(withImages, withTechStacks);
  const stageStatements = await generateSQLiteMigration(withTechStacks, withStages);
  const deletionStatements = await generateSQLiteMigration(withStages, withDeletion);
  const withCustomer = withoutRiskDeletion(await generateSQLiteDrizzleJson(Object.fromEntries(customerSchema)));
  const customerMasterStatements = await generateSQLiteMigration(withDeletion, withCustomer);
  // The dedicated legacy SQL remains safely repeatable; preserve that contract.
  const withTasks = withoutRiskDeletion(await generateSQLiteDrizzleJson(Object.fromEntries(taskSchema)));
  const collaboratorStatements = (await generateSQLiteMigration(withCustomer, withTasks)).map(statement =>
    statement.replace(/^CREATE TABLE /, "CREATE TABLE IF NOT EXISTS ")
      .replace(/^CREATE UNIQUE INDEX /, "CREATE UNIQUE INDEX IF NOT EXISTS ")
      .replace(/^CREATE INDEX /, "CREATE INDEX IF NOT EXISTS "));
  const riskPeopleStatements = (await generateSQLiteMigration(withTasks, snapshot)).map(statement =>
    statement.replace(/^CREATE TABLE /, "CREATE TABLE IF NOT EXISTS ")
      .replace(/^CREATE UNIQUE INDEX /, "CREATE UNIQUE INDEX IF NOT EXISTS ")
      .replace(/^CREATE INDEX /, "CREATE INDEX IF NOT EXISTS "));
  const coreSql = [
    "-- FDE SQLite new-database baseline. Generated in isolated CI; review before committing.",
    `-- Initial source: ${originalSource}`,
    ...coreStatements,
  ].join("\n\n").trimEnd() + "\n";
  const architectureSql = architectureStatements.join("\n\n").trimEnd() + "\n";
  const schemaBytes = fs.readFileSync(path.join(workspace, "db/schema.ts"));
  const riskImageStatements = await generateSQLiteMigration(snapshot, withRiskImages);
  const riskImageSql = riskImageStatements.map(statement =>
    statement.replace(/^CREATE TABLE /, "CREATE TABLE IF NOT EXISTS ")
      .replace(/^CREATE UNIQUE INDEX /, "CREATE UNIQUE INDEX IF NOT EXISTS ")
      .replace(/^CREATE INDEX /, "CREATE INDEX IF NOT EXISTS ")).join("\n\n").trimEnd() + "\n";
  const riskDeletionStatements = await generateSQLiteMigration(withRiskImages, currentRiskDeletion);
  const uploadStageStatements = await generateSQLiteMigration(currentRiskDeletion, withUploadStage);
  return {
    steps: [
      { file: "baseline.sql", sql: coreSql },
      { file: "project-architecture-images.sql", sql: architectureSql },
      { file: "project-tech-stack.sql", sql: stackStatements.join("\n\n").trimEnd() + "\n" },
      { file: "requirement-stage.sql", sql: stageStatements.join("\n\n").trimEnd() + "\n" },
      { file: "requirement-task-deletion.sql", sql: deletionStatements.join("\n\n").trimEnd() + "\n" },
      { file: "customer-master-profiles.sql", sql: customerMasterStatements.join("\n\n").trimEnd() + "\n" },
      { file: "task-collaborators.sql", sql: collaboratorStatements.join("\n\n").trimEnd() + "\n" },
      { file: "risk-collaborators.sql", sql: riskPeopleStatements.join("\n\n").trimEnd() + "\n" },
      { file: "project-risk-images.sql", sql: riskImageSql },
      { file: "risk-deletion.sql", sql: riskDeletionStatements.join("\n\n").trimEnd() + "\n" },
      { file: "library-upload-stage.sql", sql: uploadStageStatements.join("\n\n").trimEnd() + "\n" },
      { file: "access-requests.sql", sql: accessRequestSchema },
    ],
    source: BASELINE_SOURCE,
    // The manifest attests both schema inputs in this fixed order.
    schemaSha256: createHash("sha256").update(schemaBytes)
      .update(fs.readFileSync(path.join(workspace, "db/project-risk-images-schema.ts"))).digest("hex"),
    tables: Object.values(withRiskImages.tables).map(table => {
      if (!table || typeof table !== "object" || !("name" in table) || typeof table.name !== "string")
        throw Error("Invalid generated table metadata");
      return table.name;
    }).sort(),
  };
}
