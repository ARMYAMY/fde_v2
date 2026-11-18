/**
 * 合同条款 AI 审查契约（前后端共用）。
 *
 * 审查结果既保留原有四节摘要，也输出带原文锚点的「批注」：
 * - clauseKey / quote / occurrence 用来在合同正文中定位；
 * - advice 说明问题；suggestion 是可直接替换原文的修改建议；
 * - 无 suggestion 时只提示风险，不自动改正文。
 */
import { z } from "zod";

export const CONTRACT_CLAUSE_KEYS = [
  "purchaseService",
  "serviceTerm",
  "payment",
  "acceptance",
  "intellectualProperty",
  "confidentialityCompliance",
  "liability",
  "forceMajeure",
  "disputeResolution",
  "effectiveness",
  "otherTerms",
] as const;

export type ContractClauseKey = (typeof CONTRACT_CLAUSE_KEYS)[number];
export const ContractClauseKeySchema = z.enum(CONTRACT_CLAUSE_KEYS);

/** 与合同页 11 章标题、目录短标签保持一致；服务端用于 label→key 归一，前端用于批注卡定位。 */
export const CONTRACT_CLAUSE_META: Record<ContractClauseKey, { index: string; label: string; shortLabel: string }> = {
  purchaseService: { index: "一", label: "采购及服务内容", shortLabel: "采购内容" },
  serviceTerm: { index: "二", label: "服务期限及相关信息", shortLabel: "期限联系人" },
  payment: { index: "三", label: "价款及支付", shortLabel: "价款支付" },
  acceptance: { index: "四", label: "服务验收与异议", shortLabel: "验收" },
  intellectualProperty: { index: "五", label: "所有权和知识产权", shortLabel: "知识产权" },
  confidentialityCompliance: { index: "六", label: "保密及合规要求", shortLabel: "保密合规" },
  liability: { index: "七", label: "违约责任", shortLabel: "违约" },
  forceMajeure: { index: "八", label: "免责条款", shortLabel: "免责" },
  disputeResolution: { index: "九", label: "争议解决方式", shortLabel: "争议" },
  effectiveness: { index: "十", label: "合同的生效和变更", shortLabel: "生效变更" },
  otherTerms: { index: "十一", label: "其他约定", shortLabel: "其他约定" },
};

export const ContractReviewSeveritySchema = z.enum(["must-fix", "suggest"]);
export type ContractReviewSeverity = z.infer<typeof ContractReviewSeveritySchema>;

export const ContractReviewAnnotationSchema = z.object({
  /** 稳定标识；重新生成时前端会保留原 id，便于撤回/采纳状态跟随。 */
  id: z.string().min(1).max(120),
  clauseKey: ContractClauseKeySchema,
  severity: ContractReviewSeveritySchema,
  /** 原文片段（服务端已校验确实存在于条款正文）。为空表示整条条款级批注。 */
  quote: z.string().max(400).default(""),
  /** quote 在条款正文中的第几次出现（0-based），用于重复占位符精确定位。 */
  occurrence: z.number().int().min(0).max(50).default(0),
  /** 问题说明。 */
  advice: z.string().trim().min(1).max(400),
  /** 建议替换/追加的文字；为空表示仅提示风险，不提供自动改写。 */
  suggestion: z.string().trim().max(800).default(""),
});
export type ContractReviewAnnotation = z.infer<typeof ContractReviewAnnotationSchema>;

export const ContractAiReviewSectionSchema = z.object({
  /** 结论（一句话） */
  conclusion: z.string().min(1).max(600),
  /** 必改项：高风险条款 */
  mustFix: z.array(z.string().min(1).max(300)).max(10).default([]),
  /** 建议补充项 */
  missing: z.array(z.string().min(1).max(300)).max(10).default([]),
  /** 下一步 */
  nextSteps: z.array(z.string().min(1).max(200)).max(6).default([]),
  /** 正文批注；旧任务结果没有该字段时按空数组处理。 */
  annotations: z.array(ContractReviewAnnotationSchema).max(12).default([]),
});
export type ContractAiReviewSection = z.infer<typeof ContractAiReviewSectionSchema>;

export const ContractAiReviewResultSchema = z.object({
  source: z.enum(["ai-agent", "ai-model", "rule"]),
  sections: ContractAiReviewSectionSchema,
  agentLatencyMs: z.number().int().min(0).nullable().default(null),
});
export type ContractAiReviewResult = z.infer<typeof ContractAiReviewResultSchema>;

/** 单条批注重新生成的输入：带上用户当前看到的条款正文，允许在未保存修改上重生成。 */
export const ContractReviewFocusSchema = z.object({
  annotationId: ContractReviewAnnotationSchema.shape.id.optional(),
  clauseKey: ContractClauseKeySchema,
  clauseText: z.string().trim().min(1).max(8000),
  quote: z.string().max(400).default(""),
  occurrence: ContractReviewAnnotationSchema.shape.occurrence,
  advice: z.string().trim().min(1).max(400),
  severity: ContractReviewSeveritySchema,
});
export type ContractReviewFocus = z.infer<typeof ContractReviewFocusSchema>;

/** A standalone blank needs a real fact from the operator, not new contract language. */
export function isContractFactPlaceholder(quote: string): boolean {
  return /^(?:_{2,}|＿{2,}|（待定）|\(待定\)|待补充|TODO)$/i.test(quote.trim());
}

export type QuoteLocation = { start: number; end: number; occurrence: number };

function normalizeWithMap(text: string): { normalized: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (/\s/.test(char)) continue;
    chars.push(char);
    map.push(index);
  }
  return { normalized: chars.join(""), map };
}

function countBefore(source: string, fragment: string, end: number): number {
  if (!fragment) return 0;
  let count = 0;
  let from = 0;
  while (from < end) {
    const index = source.indexOf(fragment, from);
    if (index < 0 || index >= end) break;
    count += 1;
    from = index + Math.max(1, fragment.length);
  }
  return count;
}

/**
 * 在正文中定位原文片段：优先精确匹配，再退回忽略空白差异的匹配。
 * occurrence 为 0-based；找不到返回 null。
 */
export function locateQuote(text: string, quote: string, occurrence = 0): QuoteLocation | null {
  if (!text || !quote.trim()) return null;
  let from = 0;
  let seen = 0;
  while (seen <= occurrence) {
    const index = text.indexOf(quote, from);
    if (index < 0) break;
    if (seen === occurrence) return { start: index, end: index + quote.length, occurrence };
    seen += 1;
    from = index + Math.max(1, quote.length);
  }

  const source = normalizeWithMap(text);
  const target = normalizeWithMap(quote);
  if (!target.normalized) return null;
  let normalizedFrom = 0;
  let normalizedSeen = 0;
  while (normalizedSeen <= occurrence) {
    const index = source.normalized.indexOf(target.normalized, normalizedFrom);
    if (index < 0) break;
    if (normalizedSeen === occurrence) {
      return {
        start: source.map[index],
        end: source.map[index + target.normalized.length - 1] + 1,
        occurrence: normalizedSeen,
      };
    }
    normalizedSeen += 1;
    normalizedFrom = index + Math.max(1, target.normalized.length);
  }
  return null;
}

/** 用建议替换原文；返回替换后的正文，以及建议文字在结果中的实际 occurrence（供撤销用）。 */
export function replaceQuote(text: string, quote: string, replacement: string, occurrence = 0): { text: string; occurrence: number } | null {
  const location = locateQuote(text, quote, occurrence);
  if (!location) return null;
  const next = `${text.slice(0, location.start)}${replacement}${text.slice(location.end)}`;
  return { text: next, occurrence: countBefore(next, replacement, location.start) };
}

/** 把建议追加到条款末尾；返回追加后的正文和建议文字的实际 occurrence（供撤销用）。 */
export function appendSuggestion(text: string, suggestion: string): { text: string; occurrence: number } {
  const body = text.replace(/\s+$/, "");
  const prefix = body ? `${body}\n` : "";
  const next = `${prefix}${suggestion}`;
  return { text: next, occurrence: countBefore(next, suggestion, prefix.length) };
}
