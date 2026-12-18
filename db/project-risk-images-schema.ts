import { sqliteTable, integer, text, uniqueIndex, index } from "drizzle-orm/sqlite-core";
import { projects, projectRisks, users } from "./schema";

// A durable intent precedes filesystem writes. Tombstones keep upload retries from resurrecting deleted images.
export const projectRiskImages = sqliteTable("project_risk_images", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  riskId: integer("risk_id").notNull().references(() => projectRisks.id),
  key: text("key").notNull(),
  uploadedBy: integer("uploaded_by").notNull().references(() => users.id),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  storageKey: text("storage_key").notNull(),
  state: text("state", { enum: ["uploading", "active", "failed", "deleted"] }).notNull().default("uploading"),
  leaseUntil: integer("lease_until").notNull(),
  clearedAt: integer("cleared_at"),
  createdAt: integer("created_at").notNull(),
}, table => [uniqueIndex("idx_risk_image_operation").on(table.projectId, table.riskId, table.key),
  index("idx_risk_image_cleanup").on(table.state, table.clearedAt)]);

// Retain every file intent across retries, including a delayed writer from an expired attempt.
export const projectRiskImageFiles = sqliteTable("project_risk_image_files", {
  storageKey: text("storage_key").primaryKey(),
  imageId: integer("image_id").notNull().references(() => projectRiskImages.id),
  clearedAt: integer("cleared_at"),
});
