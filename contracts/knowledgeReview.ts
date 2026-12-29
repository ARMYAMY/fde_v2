import { z } from "zod";

const key = z.string().min(1).max(160);
const version = z.number().int().nonnegative();
const id = z.number().int().positive();
const ref = z.union([z.object({candidateKey:key}).strict(),z.object({id}).strict()]);
export const decision = z.object({
  candidateKey:key, decision:z.enum(["adopt","reject","defer"]),
  expectedVersion:version.optional(), requirementRef:ref.optional(),
}).strict();
export const reviewRound = z.object({
  reviewId:key.max(128), requestId:z.string().uuid(), expectedReviewVersion:version,
  expectedArchive:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  decisions:z.array(decision).min(1).max(500),
}).strict();
