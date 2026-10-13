import { z } from "zod";

export const ProjectBusinessTypeSchema = z.enum(["opportunity", "project"]);
export const ProjectStatusSchema = z.enum([
  "active",
  "on_hold",
  "completed",
  "archived",
]);
export const ProjectAccessLevelSchema = z.enum([
  "internal",
  "restricted",
  "confidential",
]);
export const ProjectRiskLevelSchema = z.enum(["low", "medium", "high"]);
export const ProjectFunctionalRoleSchema = z.enum([
  "sales",
  "fde",
  "developer",
  "reviewer",
  "observer",
]);
export const ProjectMemberRoleSchema = z.enum([
  "owner",
  ...ProjectFunctionalRoleSchema.options,
]);

export const ProjectCreateSchema = z.object({
  customerGroupId: z.number().int().positive(),
  name: z.string().trim().min(1).max(200),
  businessType: ProjectBusinessTypeSchema.default("opportunity"),
  ownerUserId: z.number().int().positive(),
  ownerMemberRole: ProjectFunctionalRoleSchema.optional(),
  objective: z.string().trim().max(4000).nullable().optional(),
  accessLevel: ProjectAccessLevelSchema.default("internal"),
  riskLevel: ProjectRiskLevelSchema.default("low"),
  stageId: z.number().int().positive().nullable().optional(),
  startAt: z.date().nullable().optional(),
  dueAt: z.date().nullable().optional(),
});

export const ProjectUpdateSchema = z.object({
  projectId: z.number().int().positive(),
  expectedVersion: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(200).optional(),
  background: z.string().trim().max(5000).nullable().optional(),
  objective: z.string().trim().max(4000).nullable().optional(),
  scope: z.string().trim().max(5000).nullable().optional(),
  currentSituation: z.string().trim().max(5000).nullable().optional(),
  accessLevel: ProjectAccessLevelSchema.optional(),
  riskLevel: ProjectRiskLevelSchema.optional(),
  startAt: z.date().nullable().optional(),
  dueAt: z.date().nullable().optional(),
});

export type ProjectMemberRole = z.infer<typeof ProjectMemberRoleSchema>;
