import { z } from "zod";

export const accessDecision = z.object({
  requestId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  decision: z.enum(["approved", "rejected"]),
  note: z.string().trim().max(500).refine(value => !value.includes("\0")).default(""),
}).strict();

export const delegatedDecision = accessDecision.extend({
  expectedOwnerId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export type AccessDecision = z.infer<typeof accessDecision>;
