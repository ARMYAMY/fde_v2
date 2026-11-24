/**
 * 关键人标签的统一结构。
 *
 * AI 知识包与手工录入共用同一份客户 data.stakeholders：
 * - AI 整理结果：{ role, speaker, influence, attitude, concerns, evidence: { quote, ... } }
 * - 手工新增/编辑：{ role, speaker, influence, attitude, concerns, evidence_quote }
 *
 * 这里只做字段规范化与展示映射，不新增或收缩业务取值：
 * influence 保留原值（high/medium/low 以及 AI 历史输出中的 medium-high 等），
 * concerns 统一为字符串数组，证据引用同时兼容 evidence_quote 与 evidence.quote。
 */

export interface StakeholderRecord {
  role: string;
  speaker: string;
  influence: string;
  attitude: string;
  concerns: string[];
  evidence_quote: string;
  evidence?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export const INFLUENCE_OPTIONS = [
  { value: "high", label: "高" },
  { value: "medium", label: "中" },
  { value: "low", label: "低" },
] as const;

export const INFLUENCE_LABELS: Record<string, string> = {
  high: "高",
  medium: "中",
  low: "低",
  unknown: "未知",
};

const CONCERN_SEPARATORS = /[、,，;；\n]+/;

export function normalizeText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

/** 关注点统一成去重、去空、去首尾空白的字符串数组；旧数据中的字符串按常见分隔符拆分。 */
export function normalizeConcerns(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value.map(item => normalizeText(item))
    : typeof value === "string"
      ? value.split(CONCERN_SEPARATORS).map(item => item.trim())
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function normalizeInfluence(value: unknown): string {
  return normalizeText(value) || "medium";
}

/** 证据引用：优先手工录入的 evidence_quote，其次 AI 知识包的 evidence.quote。 */
export function stakeholderEvidenceQuote(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const flat = normalizeText(record.evidence_quote);
  if (flat) return flat;
  const evidence = record.evidence;
  if (evidence && typeof evidence === "object") {
    return normalizeText((evidence as Record<string, unknown>).quote);
  }
  return "";
}

/** 规范化单个关键人并保留 AI 结构中的额外字段（如 evidence）。 */
export function normalizeStakeholder(value: unknown): StakeholderRecord {
  const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const evidence = record.evidence && typeof record.evidence === "object"
    ? record.evidence as Record<string, unknown>
    : null;
  return {
    ...record,
    role: normalizeText(record.role),
    speaker: normalizeText(record.speaker),
    influence: normalizeInfluence(record.influence),
    attitude: normalizeText(record.attitude),
    concerns: normalizeConcerns(record.concerns),
    evidence_quote: stakeholderEvidenceQuote(record),
    ...(evidence ? { evidence } : {}),
  };
}

/**
 * 保存时判断一条关键人是否值得留存：任一手工标签、角色、说话人或证据有内容即保留。
 * 仅保留默认“中”影响力且其余全空的卡片视为未填写，不写入。
 */
export function hasStakeholderContent(value: StakeholderRecord): boolean {
  const evidence = value.evidence;
  const evidenceText = evidence
    ? [evidence.quote, evidence.conclusion, evidence.speaker].map(normalizeText).join('')
    : '';
  return Boolean(
    value.role
    || value.speaker
    || value.attitude
    || value.concerns.length
    || value.evidence_quote
    || evidenceText
    || (value.influence && value.influence !== "medium"),
  );
}

/** 保存用规范化：去掉未填写卡片，保留 AI 额外字段，统一三类标签。 */
export function normalizeStakeholdersForSave(value: unknown): StakeholderRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(item => item && typeof item === "object")
    .map(normalizeStakeholder)
    .filter(hasStakeholderContent);
}

/** 服务端写入 data 前同步规范化 stakeholders，兼容旧客户端/AI 结构。 */
export function normalizeCustomerDataStakeholders(data: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(data.stakeholders)) return data;
  return { ...data, stakeholders: normalizeStakeholdersForSave(data.stakeholders) };
}

export function influenceLabel(value: unknown): string {
  const raw = normalizeText(value);
  if (!raw) return "未设置";
  return INFLUENCE_LABELS[raw] ?? raw;
}
