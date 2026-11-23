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

export const CONTRACT_REVIEW_SOURCES = ["ai-agent", "ai-model", "rule"] as const;
export const ContractReviewSourceSchema = z.enum(CONTRACT_REVIEW_SOURCES);
export type ContractReviewSource = z.infer<typeof ContractReviewSourceSchema>;

/** 批注人固定色板；避开品牌红，避免和必改红混淆。 */
export const CONTRACT_REVIEW_AUTHOR_COLORS = ["sky", "amber", "violet", "emerald", "teal", "indigo"] as const;
export const ContractReviewAuthorColorSchema = z.enum(CONTRACT_REVIEW_AUTHOR_COLORS);
export type ContractReviewAuthorColor = z.infer<typeof ContractReviewAuthorColorSchema>;

export const ContractReviewAuthorSchema = z.object({
  userId: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  colorKey: ContractReviewAuthorColorSchema,
});
export type ContractReviewAuthor = z.infer<typeof ContractReviewAuthorSchema>;

/** 同一用户在不同合同、不同审查中保持同一颜色。 */
export function annotationAuthorColor(userId: number): ContractReviewAuthorColor {
  const index = Math.abs(Math.trunc(userId)) % CONTRACT_REVIEW_AUTHOR_COLORS.length;
  return CONTRACT_REVIEW_AUTHOR_COLORS[index];
}

/** 服务端按会话用户生成批注人；优先实名，其次显示名、用户名。 */
export function contractReviewAuthor(actor: { id: number; username?: string | null; displayName?: string | null; realName?: string | null }): ContractReviewAuthor {
  const name = (actor.realName ?? "").trim() || (actor.displayName ?? "").trim() || (actor.username ?? "").trim() || `用户${actor.id}`;
  return { userId: actor.id, name: name.slice(0, 80), colorKey: annotationAuthorColor(actor.id) };
}

export const ContractReviewAnnotationSchema = z.object({
  /** 稳定标识；多人合并后由 mergeReviewAnnotations 统一生成 merged-<hash>。 */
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
  /** 批注人；旧结果没有该字段时为空数组。 */
  authors: z.array(ContractReviewAuthorSchema).max(8).default([]),
  /** 该审查结果是否基于旧版合同正文。 */
  stale: z.boolean().default(false),
});
export type ContractReviewAnnotation = z.infer<typeof ContractReviewAnnotationSchema>;

const ANNOTATION_MERGE_SEPARATOR = "\u001f";

function annotationMergeKey(annotation: ContractReviewAnnotation): string {
  return [annotation.clauseKey, annotation.quote, annotation.occurrence, annotation.advice].join(ANNOTATION_MERGE_SEPARATOR);
}

/** FNV-1a 32-bit：前后端共用，不依赖 Node crypto。 */
export function stableAnnotationHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 合并多人审查结果：同一条款、同一原文位置、同一问题的批注合成一条，
 * authors 保留所有批注人；suggestion 取输入顺序中第一个非空值（调用方按新旧排序）。
 */
export function mergeReviewAnnotations(annotations: ContractReviewAnnotation[]): ContractReviewAnnotation[] {
  const groups = new Map<string, ContractReviewAnnotation>();
  for (const annotation of annotations) {
    const key = annotationMergeKey(annotation);
    const current = groups.get(key);
    if (!current) {
      groups.set(key, {
        ...annotation,
        id: `merged-${stableAnnotationHash(key)}`,
        authors: [...(annotation.authors ?? [])],
        stale: annotation.stale ?? false,
      });
      continue;
    }
    if (annotation.severity === "must-fix") current.severity = "must-fix";
    if (!current.suggestion && annotation.suggestion) current.suggestion = annotation.suggestion;
    current.stale = current.stale && (annotation.stale ?? false);
    for (const author of annotation.authors ?? []) {
      if (current.authors.length >= 8) break;
      if (!current.authors.some(item => item.userId === author.userId)) current.authors.push(author);
    }
  }
  return Array.from(groups.values());
}

/** 按条款顺序、出现位置、严重度、问题说明排序，保证多人合并后的编号稳定。 */
export function sortReviewAnnotations(annotations: ContractReviewAnnotation[]): ContractReviewAnnotation[] {
  const clauseOrder = new Map(CONTRACT_CLAUSE_KEYS.map((key, index) => [key, index]));
  return annotations.slice().sort((left, right) =>
    (clauseOrder.get(left.clauseKey) ?? 99) - (clauseOrder.get(right.clauseKey) ?? 99)
    || left.occurrence - right.occurrence
    || (left.severity === right.severity ? 0 : left.severity === "must-fix" ? -1 : 1)
    || left.advice.localeCompare(right.advice, "zh-CN"));
}

/** 给整份审查结果盖批注人，并把批注 id 统一成多人合并后的稳定 id。 */
export function withReviewAuthor(result: ContractAiReviewResult, author: ContractReviewAuthor): ContractAiReviewResult {
  const annotations = mergeReviewAnnotations(result.sections.annotations.map(annotation => ({ ...annotation, authors: [author], stale: false })));
  return {
    ...result,
    author,
    sections: { ...result.sections, annotations: annotations.slice(0, 12) },
  };
}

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
  source: ContractReviewSourceSchema,
  /** 本次审查的触发人（批注人）。 */
  author: ContractReviewAuthorSchema.optional(),
  sections: ContractAiReviewSectionSchema,
  agentLatencyMs: z.number().int().min(0).nullable().default(null),
});
export type ContractAiReviewResult = z.infer<typeof ContractAiReviewResultSchema>;

export const ContractAiReviewPrimarySchema = z.object({
  author: ContractReviewAuthorSchema,
  source: ContractReviewSourceSchema,
  stale: z.boolean().default(false),
  conclusion: z.string().min(1).max(600),
  mustFix: z.array(z.string().min(1).max(300)).max(10).default([]),
  missing: z.array(z.string().min(1).max(300)).max(10).default([]),
  nextSteps: z.array(z.string().min(1).max(200)).max(6).default([]),
  updatedAt: z.string().min(1),
});
export type ContractAiReviewPrimary = z.infer<typeof ContractAiReviewPrimarySchema>;

export const ContractAiReviewReviewerSchema = z.object({
  userId: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  colorKey: ContractReviewAuthorColorSchema,
  source: ContractReviewSourceSchema,
  revisionNo: z.number().int().min(0),
  stale: z.boolean().default(false),
  updatedAt: z.string().min(1),
  annotationCount: z.number().int().min(0),
});
export type ContractAiReviewReviewer = z.infer<typeof ContractAiReviewReviewerSchema>;

/** 合同页共享批注 feed：所有用户的审查结果合并后的视图。 */
export const ContractAiReviewFeedSchema = z.object({
  primary: ContractAiReviewPrimarySchema.nullable(),
  annotations: z.array(ContractReviewAnnotationSchema).max(120).default([]),
  reviewers: z.array(ContractAiReviewReviewerSchema).max(20).default([]),
});
export type ContractAiReviewFeed = z.infer<typeof ContractAiReviewFeedSchema>;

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
