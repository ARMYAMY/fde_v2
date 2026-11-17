/** openJiuwen 中台配置契约：secret 永不回传明文，只有 hasSecret。 */
import { z } from "zod";

export const OpenJiuwenChecksSchema = z.object({
  tokenOk: z.boolean(),
  tokenLatencyMs: z.number().int().nullable(),
  tokenError: z.string().nullable().optional(),
  agentOk: z.boolean(),
  agentLatencyMs: z.number().int().nullable(),
  agentError: z.string().nullable().optional(),
  toolCount: z.number().int().nullable(),
  checkedNote: z.string(),
});
export type OpenJiuwenChecks = z.infer<typeof OpenJiuwenChecksSchema>;

export const OpenJiuwenStatusSchema = z.object({
  state: z.enum(["enabled", "disabled", "unconfigured", "error"]),
  source: z.enum(["database", "env", "none"]),
  version: z.number().int(),
  hasSecret: z.boolean(),
  contractShortCode: z.string().nullable(),
  checkedAt: z.string().nullable(),
  checks: OpenJiuwenChecksSchema.nullable(),
});
export type OpenJiuwenStatus = z.infer<typeof OpenJiuwenStatusSchema>;

export const OpenJiuwenTestInputSchema = z.object({
  authBase: z.string().min(1, "认证地址未填写"),
  realm: z.string().min(1, "Realm 未填写"),
  clientId: z.string().min(1, "Client ID 未填写"),
  /** 测试连接时必须提供明文（不落库）。 */
  clientSecret: z.string().min(1, "Client Secret 未填写"),
  gateway: z.string().min(1, "网关地址未填写"),
  workspaceId: z.string().min(1, "工作空间 ID 未填写"),
  agentShortCode: z.string().min(1, "智能体渠道未填写"),
});
export type OpenJiuwenTestInput = z.infer<typeof OpenJiuwenTestInputSchema>;

export const OpenJiuwenSaveInputSchema = OpenJiuwenTestInputSchema.omit({ clientSecret: true }).extend({
  /** 留空=清除密文回退 env；undefined 字段不可传（表单恒传空串或新值）。 */
  clientSecret: z.string().optional(),
  contractShortCode: z.string().optional(),
  expectedVersion: z.number().int().min(0),
});
export type OpenJiuwenSaveInput = z.infer<typeof OpenJiuwenSaveInputSchema>;

export const OpenJiuwenDisableInputSchema = z.object({
  expectedVersion: z.number().int().min(1),
});
