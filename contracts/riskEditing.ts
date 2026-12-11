import { z } from "zod";

export const RISK_TEXT_LIMIT = 5000;
export const riskDescription = z.string().trim().min(1).max(RISK_TEXT_LIMIT);
export const riskLevel = z.enum(["high", "medium", "low"]);
export const riskEditFields = z.object({
  description: riskDescription.optional(),
  impact: z.string().trim().max(RISK_TEXT_LIMIT).nullable().optional(),
  likelihood: riskLevel.optional(),
  mitigation: z.string().trim().max(RISK_TEXT_LIMIT).nullable().optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
});

export type RiskEditFields = z.infer<typeof riskEditFields>;
export type RiskCreateInput = RiskEditFields & {
  description: string;
  projectId: number;
  expectedProjectVersion: number;
  operationId?: string;
};
export type RiskUpdateInput = RiskEditFields & {
  riskId: number;
  expectedVersion: number;
  operationId?: string;
};
