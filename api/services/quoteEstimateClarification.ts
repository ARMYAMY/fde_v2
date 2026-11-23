import { TRPCError } from "@trpc/server";

/**
 * AI 缺少可报价信息时，问题必须结构化回传，页面才能就地提供逐条补充入口。
 * 单独成模块，避免估算服务被测试替身整体 mock 后丢失错误识别逻辑。
 */
export const BUILDER_CLARIFICATION_MESSAGE = "请补齐影响报价的信息后重新估算";

export function builderClarificationQuestions(error: unknown): string[] | null {
  if (!(error instanceof TRPCError) || error.message !== BUILDER_CLARIFICATION_MESSAGE) return null;
  const raw = (error.cause as { questions?: unknown } | null | undefined)?.questions;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((question): question is string => typeof question === "string")
    .map(question => question.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map(question => question.slice(0, 500));
}
