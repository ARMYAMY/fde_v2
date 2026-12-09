import { z } from "zod";

export const riskDeletionTarget = z.object({
  projectId: z.number().int().positive(),
  riskId: z.number().int().positive(),
});
export const riskDeletionInput = riskDeletionTarget.extend({
  expectedVersion: z.number().int().nonnegative(),
  operationId: z.string().uuid(),
});
export type RiskDeletionInput = z.infer<typeof riskDeletionInput>;
export type RiskDeletionTarget = z.infer<typeof riskDeletionTarget>;
