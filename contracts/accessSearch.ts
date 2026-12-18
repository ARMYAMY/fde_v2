import { z } from "zod";

export const accessSearchInput = z.object({
  objectType: z.enum(["customer", "project"]),
  keyword: z.string().trim().min(1).max(200).refine(value => !value.includes("\0")),
  cursor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(30).default(15),
}).strict();

export type AccessSearchInput = z.infer<typeof accessSearchInput>;

export type AccessTarget =
  | { objectType: "customer"; id: number; name: string; industry: string | null; canApply: boolean }
  | { objectType: "project"; id: number; code: string; name: string; canApply: boolean };
