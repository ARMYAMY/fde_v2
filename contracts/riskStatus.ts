import { z } from "zod";
import { RISK_STATUSES } from "../domain/project/riskStatus";

export const RISK_STATUS_NOTE_LIMIT = 1000;
export const riskStatusInput = z.object({
  riskId: z.number().int().positive(),
  expectedVersion: z.number().int().nonnegative(),
  operationId: z.string().uuid().optional(),
  status: z.enum(RISK_STATUSES),
  note: z.string().trim().max(RISK_STATUS_NOTE_LIMIT).nullable().optional(),
});
export type RiskStatusInput = z.infer<typeof riskStatusInput>;
