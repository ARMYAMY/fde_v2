import { z } from "zod";

const fields = {
  objectId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(1, "请填写申请理由").max(500, "申请理由最多 500 个字符")
    .refine(value => !value.includes("\0"), "申请理由包含无效字符"),
};

export const accessSubmission = z.discriminatedUnion("objectType", [
  z.object({ ...fields, objectType: z.literal("customer") }).strict(),
  z.object({ ...fields, objectType: z.literal("project"), code: z.string().trim().min(1).max(200) }).strict(),
]);

export type AccessSubmission = z.infer<typeof accessSubmission>;
