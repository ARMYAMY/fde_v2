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
  /** 连接口径（不含 secret）：对接页只读展示。 */
  authBase: z.string().nullable(),
  gateway: z.string().nullable(),
  realm: z.string().nullable(),
  clientId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  agentShortCode: z.string().nullable(),
  contractShortCode: z.string().nullable(),
  checkedAt: z.string().nullable(),
  checks: OpenJiuwenChecksSchema.nullable(),
});
export type OpenJiuwenStatus = z.infer<typeof OpenJiuwenStatusSchema>;

/** Agent 中台智能体目录项：名称与渠道短码以平台为准。 */
export const OpenJiuwenAgentSchema = z.object({
  agentId: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.string().nullable(),
  creator: z.string().nullable(),
  shortCode: z.string().nullable(),
  channelStatus: z.string().nullable(),
  channelType: z.string().nullable(),
  /** 当前绑定的业务入口；同一 Agent 可同时承担默认与合同审查。 */
  roles: z.array(z.enum(["default", "contract"])),
});
export type OpenJiuwenAgent = z.infer<typeof OpenJiuwenAgentSchema>;

/** 模块路由目标：只存平台稳定 ID（agentId / workflowId），名称由目录实时解析。 */
export const AgentTargetSchema = z.object({
  kind: z.enum(["agent", "workflow"]),
  id: z.string().min(1),
});
export type AgentTarget = z.infer<typeof AgentTargetSchema>;

/** 绑定路由：moduleKey 必须在注册表内；targets 为空 = 跟随默认智能体。 */
export const AgentRouteBindInputSchema = z.object({
  moduleKey: z.string().min(1),
  targets: z.array(AgentTargetSchema).max(8),
  expectedVersion: z.number().int().nonnegative(),
});
export type AgentRouteBindInput = z.infer<typeof AgentRouteBindInputSchema>;

/** 设置页路由行：绑定目标 + 目录解析出的展示名/状态。 */
export const AgentRouteRowSchema = z.object({
  moduleKey: z.string(),
  label: z.string(),
  description: z.string(),
  kinds: z.array(z.enum(["agent", "workflow"])),
  targets: z.array(
    z.object({
      kind: z.enum(["agent", "workflow"]),
      id: z.string(),
      /** 目录解析出的名称；缺失时为 null（界面显示「目录中不存在」）。 */
      name: z.string().nullable(),
      /** 是否已发布网页渠道。 */
      published: z.boolean(),
      /** 目录中已不存在（平台删除或尚未同步）。 */
      missing: z.boolean(),
    })
  ),
  /** route = 使用本行绑定；default = 跟随默认智能体。 */
  effective: z.enum(["route", "default"]),
});
export type AgentRouteRow = z.infer<typeof AgentRouteRowSchema>;

export const AgentRoutesResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  version: z.number().int(),
  /** 默认智能体（全局兜底）：目录中的 agentId 与名称。 */
  defaultAgentId: z.string().nullable(),
  defaultAgentName: z.string().nullable(),
  routes: z.array(AgentRouteRowSchema),
});
export type AgentRoutesResult = z.infer<typeof AgentRoutesResultSchema>;

/** openJiuwen 工作流目录项：接口与 Agent 同构，名称与发布状态以平台为准。 */
export const OpenJiuwenWorkflowSchema = z.object({
  workflowId: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.string().nullable(),
  creator: z.string().nullable(),
  shortCode: z.string().nullable(),
  channelStatus: z.string().nullable(),
  channelType: z.string().nullable(),
});
export type OpenJiuwenWorkflow = z.infer<typeof OpenJiuwenWorkflowSchema>;

export const OpenJiuwenAgentsResultSchema = z.object({
  ok: z.boolean(),
  /** 同步失败时的可读原因；有缓存时仍返回上次同步的目录。 */
  error: z.string().nullable(),
  /** true = 当前展示的是上次同步缓存。 */
  stale: z.boolean(),
  workspaceId: z.string().nullable(),
  syncedAt: z.string().nullable(),
  agents: z.array(OpenJiuwenAgentSchema),
  /** 工作流目录：与 Agent 同一同步节奏与缓存。 */
  workflows: z.array(OpenJiuwenWorkflowSchema),
});
export type OpenJiuwenAgentsResult = z.infer<typeof OpenJiuwenAgentsResultSchema>;

export const OpenJiuwenBindAgentInputSchema = z.object({
  role: z.enum(["default", "contract"]),
  /** 空串仅对 contract 有效：合同审查跟随默认 Agent。 */
  agentId: z.string().trim().max(200),
  expectedVersion: z.number().int().min(1),
});
export type OpenJiuwenBindAgentInput = z.infer<typeof OpenJiuwenBindAgentInputSchema>;

export const OpenJiuwenTestInputSchema = z.object({
  authBase: z.string().min(1, "认证地址未填写"),
  realm: z.string().min(1, "Realm 未填写"),
  clientId: z.string().min(1, "Client ID 未填写"),
  /** 明文只用于本次测试（不落库）；留空=沿用已保存密文或 env，仅首次配置必须提供。 */
  clientSecret: z.string().optional(),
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
