import { z } from "zod";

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

export type VisitMaterialVisit = z.infer<typeof visitMaterialVisitInput>;
export type VisitMaterialReference = z.infer<typeof visitMaterialReferenceInput>;
export type OrganizeVisitMaterialInput = z.infer<typeof organizeVisitMaterialInput>;
export type VisitMaterialStatus = "pending" | "organizing" | "failed" | "done";
