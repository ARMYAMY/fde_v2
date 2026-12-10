import { z } from "zod";
import { MAX_VISIT_MATERIAL_LENGTH } from "./visitMaterials";
import { VisitSummarySchema } from "./visitAnalysis";

export const visitMaterialVisitInput = z.object({
  customerGroupId: z.number().int().positive(),
  visitId: z.number().int().positive(),
});

export const visitMaterialReferenceInput = visitMaterialVisitInput.extend({
  batchId: z.number().int().positive(),
  version: z.number().int().positive(),
});

export const organizeVisitMaterialInput = visitMaterialReferenceInput.extend({
  requestId: z.string().uuid(),
  // Required when explicitly retrying a failed execution. This is a task CAS
  // version, never the selected material version.
  expectedTaskVersion: z.number().int().nonnegative().optional(),
});

export const appendVisitMaterialsInput = visitMaterialVisitInput.extend({
  submissionId: z.string().uuid(),
  content: z.string().max(MAX_VISIT_MATERIAL_LENGTH).refine(value => value.trim().length > 0, "请填写拜访原文"),
  fileName: z.string().min(1).max(255).optional(),
  participants: z.string().trim().max(500).optional(),
});

export const visitMaterialResultInput = visitMaterialReferenceInput.extend({
  taskId: z.number().int().positive(),
  summaryId: z.number().int().positive(),
});

export const reviewMaterialResultInput = visitMaterialResultInput.extend({
  expectedTaskVersion: z.number().int().nonnegative(),
  expectedReviewToken: z.string().regex(/^[a-f0-9]{64}$/),
  summary: VisitSummarySchema,
});

export type VisitMaterialVisit = z.infer<typeof visitMaterialVisitInput>;
export type VisitMaterialReference = z.infer<typeof visitMaterialReferenceInput>;
export type OrganizeVisitMaterialInput = z.infer<typeof organizeVisitMaterialInput>;
export type AppendVisitMaterialsInput = z.infer<typeof appendVisitMaterialsInput>;
export type VisitMaterialResultReference = z.infer<typeof visitMaterialResultInput>;
export type ReviewMaterialResultInput = z.infer<typeof reviewMaterialResultInput>;
export type VisitMaterialStatus = "pending" | "organizing" | "failed" | "done";
