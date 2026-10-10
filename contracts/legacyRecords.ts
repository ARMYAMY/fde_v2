import { z } from "zod";

export const EvidenceSourceTypeSchema = z.enum([
  "visit",
  "transcript",
  "visit_summary",
  "visit_brief",
]);

export const ExecutionSourceTypeSchema = z.enum([
  "action_item",
  "milestone",
  "weekly_progress",
]);

export const LegacySourceTypeSchema = z.union([
  EvidenceSourceTypeSchema,
  ExecutionSourceTypeSchema,
]);

export type EvidenceSourceType = z.infer<typeof EvidenceSourceTypeSchema>;
export type ExecutionSourceType = z.infer<typeof ExecutionSourceTypeSchema>;
export type LegacySourceType = z.infer<typeof LegacySourceTypeSchema>;
