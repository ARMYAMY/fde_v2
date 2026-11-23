import { z } from "zod";

/** 只接受 http(s) 地址；空串表示清除自定义地址。阻止把 Bearer Key 发往 file:/ftp: 等协议。 */
const aiBaseUrlSchema = z
  .string()
  .trim()
  .max(512)
  .refine(value => value === "" || /^https?:\/\/[^\s]+$/i.test(value), "baseUrl 必须是 http(s) 地址");

export const aiPurposeSchema = z.enum([
  "knowledge_package",
  "weekly_report",
  "weekly_section",
]);
export const chatRequestSchema = z
  .object({
    purpose: aiPurposeSchema,
    messages: z
      .array(
        z
          .object({
            role: z.enum(["system", "user", "assistant"]),
            content: z.string().min(1),
          })
          .strict()
      )
      .min(1)
      .max(32),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: z.number().int().positive().max(32768).optional(),
    stream: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.purpose === "weekly_section" && (v.max_tokens ?? 8192) > 8192)
      ctx.addIssue({ code: "custom", message: "章节生成输出上限为8192" });
  });
export const configInputSchema = z
  .object({
    apiKey: z.string().trim().max(4096).optional(),
    baseUrl: aiBaseUrlSchema.optional(),
    model: z.string().trim().max(200).optional(),
    /** 深度思考开关；省略时沿用当前值（首次配置默认开启）。 */
    thinkingEnabled: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export const listModelsInputSchema = z
  .object({
    apiKey: z.string().trim().max(4096).optional(),
    baseUrl: aiBaseUrlSchema.optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type AiStatus = {
  state: "configured" | "unconfigured" | "disabled" | "error";
  version: number;
};
export type CapabilityCheck = {
  state: "passed" | "unavailable" | "unknown";
  message: string;
};
export type AiChecks = { text: CapabilityCheck; audio: CapabilityCheck };
export type AiModelList = {
  baseUrl: string;
  models: { id: string; ownedBy?: string }[];
};
