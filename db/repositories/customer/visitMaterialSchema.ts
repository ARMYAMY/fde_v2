import { foreignKey, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { analysisTasks, customerGroups, customers, users } from "../../schema";

// Declarations only. Creation and upgrades belong to the coordinated bootstrap
// change; application requests must never create these tables.
export const visitMaterials = sqliteTable("customer_visit_materials", {
  visitId: integer("visit_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  fileName: text("file_name"),
  participants: text("participants"),
  requestHash: text("request_hash").notNull(),
}, table => [primaryKey({ columns: [table.visitId, table.version] })]);

export const visitMaterialBatches = sqliteTable("customer_visit_material_batches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  visitId: integer("visit_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  submissionId: text("submission_id").notNull(),
  requestHash: text("request_hash").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
}, table => [
  uniqueIndex("visit_material_batch_submission").on(table.visitId, table.submissionId),
  uniqueIndex("visit_material_batch_visit").on(table.id, table.visitId),
]);

export const visitMaterialVersions = sqliteTable("customer_visit_material_versions", {
  visitId: integer("visit_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  version: integer("material_version").notNull(),
  batchId: integer("batch_id").notNull(),
}, table => [
  primaryKey({ columns: [table.visitId, table.version] }),
  uniqueIndex("visit_material_version_identity").on(table.batchId, table.visitId, table.version),
  foreignKey({ columns: [table.batchId, table.visitId], foreignColumns: [visitMaterialBatches.id, visitMaterialBatches.visitId] }).onDelete("cascade"),
  foreignKey({ columns: [table.visitId, table.version], foreignColumns: [visitMaterials.visitId, visitMaterials.version] }).onDelete("cascade"),
]);

export const visitMaterialRuns = sqliteTable("customer_visit_material_runs", {
  taskId: integer("task_id").primaryKey().references(() => analysisTasks.id, { onDelete: "cascade" }),
  customerGroupId: integer("customer_group_id").notNull().references(() => customerGroups.id),
  visitId: integer("visit_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  version: integer("material_version").notNull(),
  batchId: integer("batch_id").notNull(),
  requestId: text("request_id").notNull(),
  requestedBy: integer("requested_by").notNull().references(() => users.id),
}, table => [
  uniqueIndex("visit_material_run_request").on(table.requestedBy, table.requestId),
  foreignKey({ columns: [table.batchId, table.visitId, table.version], foreignColumns: [visitMaterialVersions.batchId, visitMaterialVersions.visitId, visitMaterialVersions.version] }),
]);
