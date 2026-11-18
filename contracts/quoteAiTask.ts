import { z } from "zod";
export const QuoteAiTaskKindSchema = z.enum(["optimize", "copilot", "advice", "rewrite", "contractReview", "recognize", "parseRequirement", "draft"]);
export type QuoteAiTaskKind = z.infer<typeof QuoteAiTaskKindSchema>;
export const StartQuoteAiTaskSchema = z.object({
  requestId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  kind: QuoteAiTaskKindSchema,
  scope: z.string().min(1).max(240),
  input: z.unknown(),
});
