import { canManageModels } from "@contracts/accountRole";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  aiEndpointModelsInputSchema,
  aiEndpointsInputSchema,
  aiEndpointTestInputSchema,
  configInputSchema,
  listModelsInputSchema,
} from "@contracts/aiService";
import {
  AgentRouteBindInputSchema,
  OpenJiuwenBindAgentInputSchema,
  OpenJiuwenBundleExportInputSchema,
  OpenJiuwenBundleImportInputSchema,
  OpenJiuwenDisableInputSchema,
  OpenJiuwenSaveInputSchema,
  OpenJiuwenTestInputSchema,
} from "@contracts/openjiuwen";
import { createRouter, adminQuery, protectedQuery } from "../middleware";
import {
  aiAdminSettings,
  aiServiceStatus,
  disableAiSettings,
  listAiModels,
  listEndpointModels,
  saveAiEndpoints,
  saveAiSettings,
  testAiEndpoint,
  testAiSettings,
} from "../services/aiServiceConfig";
import {
  disableOpenJiuwenConfig,
  exportOpenJiuwenBundle,
  importOpenJiuwenBundle,
  openJiuwenStatus,
  saveOpenJiuwenConfig,
  testOpenJiuwenConfig,
  testSavedOpenJiuwenConfig,
  OpenJiuwenConfigError,
} from "../services/openjiuwenConfig";
import { bindOpenJiuwenAgent, listOpenJiuwenAgents } from "../services/openjiuwenAgents";
import { bindOpenJiuwenRoute, listOpenJiuwenRoutes } from "../services/openjiuwenRoutes";
import { AiServiceError } from "../services/aiResources";

async function safe<T>(fn: () => T | Promise<T>) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof OpenJiuwenConfigError)
      throw new TRPCError({
        code: error.status === 409 ? "CONFLICT" : "BAD_REQUEST",
        message: error.message,
      });
    if (error instanceof AiServiceError)
      throw new TRPCError({
        code:
          error.status === 409
            ? "CONFLICT"
            : error.status === 429
              ? "TOO_MANY_REQUESTS"
              : "BAD_REQUEST",
        message: error.message,
      });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "AI配置操作未完成，请刷新核对当前状态",
    });
  }
}
const modelSettings = protectedQuery.use(({ ctx, next }) => {
  if (!canManageModels(ctx.user.role)) throw new TRPCError({ code: "FORBIDDEN", message: "需要公共服务维护权限" });
  return next({ ctx });
});
export const aiSettingsRouter = createRouter({
  status: protectedQuery.query(() => aiServiceStatus()),
  get: modelSettings.query(() => safe(aiAdminSettings)),
  test: adminQuery
    .input(configInputSchema)
    .mutation(({ input, ctx }) =>
      safe(() => testAiSettings(input, ctx.user.id))
    ),
  listModels: adminQuery
    .input(listModelsInputSchema)
    .mutation(({ input, ctx }) =>
      safe(() => listAiModels(input, ctx.user.id))
    ),
  save: adminQuery
    .input(configInputSchema)
    .mutation(({ input, ctx }) =>
      safe(() => saveAiSettings(input, ctx.user.id))
    ),
  disable: adminQuery
    .input(
      z.object({ expectedVersion: z.number().int().nonnegative() }).strict()
    )
    .mutation(({ input, ctx }) =>
      safe(() => disableAiSettings(input.expectedVersion, ctx.user.id))
    ),

  // —— 多连接（首选连接 → 兜底连接）+ 每条连接的首选/兜底模型 ——
  endpointsSave: modelSettings
    .input(aiEndpointsInputSchema)
    .mutation(({ input, ctx }) => safe(() => saveAiEndpoints(input, ctx.user.id, ctx.user.role))),
  endpointTest: modelSettings
    .input(aiEndpointTestInputSchema)
    .mutation(({ input, ctx }) => safe(() => testAiEndpoint(input, ctx.user.id, ctx.user.role))),
  endpointModels: modelSettings
    .input(aiEndpointModelsInputSchema)
    .mutation(({ input, ctx }) => safe(() => listEndpointModels(input, ctx.user.id, ctx.user.role))),

  // —— openJiuwen（AI 中台）配置：库配置优先、env 兜底；secret 只存密文 ——
  openjiuwenStatus: adminQuery.query(() => openJiuwenStatus()),
  openjiuwenTest: adminQuery
    .input(OpenJiuwenTestInputSchema)
    .mutation(({ input, ctx }) => safe(() => testOpenJiuwenConfig(input, ctx.user))),
  openjiuwenTestSaved: adminQuery
    .mutation(({ ctx }) => safe(() => testSavedOpenJiuwenConfig(ctx.user))),
  openjiuwenSave: adminQuery
    .input(OpenJiuwenSaveInputSchema)
    .mutation(({ input, ctx }) => safe(() => saveOpenJiuwenConfig(input, ctx.user))),
  openjiuwenDisable: adminQuery
    .input(OpenJiuwenDisableInputSchema)
    .mutation(({ input, ctx }) => safe(() => disableOpenJiuwenConfig(input.expectedVersion, ctx.user.id))),

  /** 配置迁移包：口令加密 Client Secret / 桥接 Token，文件由前端下载/上传。 */
  openjiuwenExportBundle: adminQuery
    .input(OpenJiuwenBundleExportInputSchema)
    .mutation(({ input }) => safe(() => exportOpenJiuwenBundle(input.passphrase))),
  openjiuwenImportBundle: adminQuery
    .input(OpenJiuwenBundleImportInputSchema)
    .mutation(({ input, ctx }) => safe(() => importOpenJiuwenBundle(input, ctx.user))),

  // —— Agent 中台智能体目录：名称来自平台，缓存用于展示与路由绑定 ——
  openjiuwenAgents: adminQuery.query(() => safe(() => listOpenJiuwenAgents())),
  openjiuwenAgentsSync: adminQuery.mutation(() => safe(() => listOpenJiuwenAgents({ refresh: true }))),
  openjiuwenBindAgent: adminQuery
    .input(OpenJiuwenBindAgentInputSchema)
    .mutation(({ input, ctx }) => safe(() => bindOpenJiuwenAgent(input, ctx.user))),
  /** 业务入口 × 智能体 路由：只存平台稳定 ID；空 targets = 跟随默认智能体。 */
  agentRoutes: adminQuery.query(() => safe(() => listOpenJiuwenRoutes())),
  agentRouteBind: adminQuery
    .input(AgentRouteBindInputSchema)
    .mutation(({ input, ctx }) => safe(() => bindOpenJiuwenRoute(input, ctx.user))),
});
