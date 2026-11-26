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

/** 一条接口连接：地址 + Key + 首选模型 + 兜底模型；顺序即优先级（第一条为首选连接）。 */
export const aiEndpointInputSchema = z
  .object({
    /** 已保存连接的 ID；新填写项不带 ID。 */
    id: z.number().int().positive().optional(),
    label: z.string().trim().max(60),
    baseUrl: aiBaseUrlSchema,
    /** 省略 = 沿用该连接已保存的 Key；新建连接必须填写。 */
    apiKey: z.string().trim().max(4096).optional(),
    /** 首选模型；空串表示沿用环境默认模型。 */
    model: z.string().trim().max(200).optional(),
    /** 兜底模型；空串表示该连接不做模型级兜底。 */
    fallbackModel: z.string().trim().max(200).optional(),
    enabled: z.boolean(),
  })
  .strict();
export const aiEndpointsInputSchema = z
  .object({
    expectedVersion: z.number().int().nonnegative(),
    thinkingEnabled: z.boolean().optional(),
    /** 最多 5 条连接（含首选）：再多只会拉长失败时的等待。 */
    endpoints: z.array(aiEndpointInputSchema).min(1).max(5),
  })
  .strict();
export const aiEndpointTestInputSchema = z
  .object({
    endpoint: aiEndpointInputSchema,
    thinkingEnabled: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export const aiEndpointModelsInputSchema = z
  .object({
    endpoint: aiEndpointInputSchema.pick({ id: true, baseUrl: true, apiKey: true }),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();

/** 单个连接的检测结果：首选模型 + 兜底模型各测一次。 */
export type AiEndpointChecks = {
  primary: CapabilityCheck;
  fallback: CapabilityCheck | null;
};
export type AiEndpointView = {
  /** null = 尚未保存的新连接。 */
  id: number | null;
  label: string;
  baseUrl: string;
  hasKey: boolean;
  model: string;
  fallbackModel: string;
  enabled: boolean;
  checks: AiEndpointChecks | null;
  checkedAt: string | null;
};
/** 实际调用时会依次尝试的「连接 × 模型」组合，供界面展示生效链路。 */
export type AiChainStep = {
  endpointId: number | null;
  label: string;
  model: string;
  role: "primary" | "fallback";
};
export type AiEndpointsView = {
  endpoints: AiEndpointView[];
  chain: AiChainStep[];
};
