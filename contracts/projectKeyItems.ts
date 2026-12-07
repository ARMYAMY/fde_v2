import { z } from "zod";

export const KeyItemsProjectSchema = z.object({
  projectId: z.number().int().positive(),
});
export const KeyItemIdentitySchema = KeyItemsProjectSchema.extend({
  key: z.string().uuid(),
});
const content = z
  .string()
  .refine(value => Array.from(value).length <= 200, "最多填写200字")
  .transform(value => value.trim());
export const KeyItemCreateSchema = KeyItemIdentitySchema.extend({
  text: content,
});
export const KeyItemDeleteSchema = KeyItemIdentitySchema.extend({
  expectedVersion: z.number().int().nonnegative(),
  operationId: z.string().uuid(),
});
export const KeyItemUpdateSchema = KeyItemDeleteSchema.extend({
  text: content,
});
