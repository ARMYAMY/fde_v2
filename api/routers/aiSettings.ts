import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { configInputSchema } from "@contracts/aiService";
import { createRouter, adminQuery, protectedQuery } from "../middleware";
import {
  aiAdminSettings,
  aiServiceStatus,
  disableAiSettings,
  saveAiSettings,
  testAiSettings,
} from "../services/aiServiceConfig";
import { AiServiceError } from "../services/aiResources";

async function safe<T>(fn: () => T | Promise<T>) {
  try {
    return await fn();
  } catch (error) {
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
export const aiSettingsRouter = createRouter({
  status: protectedQuery.query(() => aiServiceStatus()),
  get: adminQuery.query(() => safe(aiAdminSettings)),
  test: adminQuery
    .input(configInputSchema)
    .mutation(({ input, ctx }) =>
      safe(() => testAiSettings(input, ctx.user.id))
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
});
