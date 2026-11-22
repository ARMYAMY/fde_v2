/**
 * openJiuwen 知识库快照渲染 + 脱敏过滤器（写入侧强制，不靠人自觉）。
 *
 * 硬红线（接入方案建议书 §4 决策点 1，无选项）：
 * - `breakdownJson.projectSummary` 全部成本/毛利字段（internalCost/margin/红线）永不入库；
 * - `lines[].internalExplanation`（内部口径说明）永不入库；
 * - 价目表内部成本单价、毛利红线、折扣审批阈值永不入库；
 * - 客户联系人 PII（contactName/Phone/Email、ownerPhone/Email）永不入库；
 * - 精确金额永不入库：只落「金额档」（区间），区间是粗粒度、不可反推的口径。
 *
 * 默认口径 b（硬红线 + 客户 PII/金额脱敏后出域）：客户名称在正文与模型上下文里
 * 一律替换为稳定别名（客户-ab12cd）；真实客户名只留在内部库的 metadata 列供
 * 过滤与界面展示，不出域。
 */
import { createHash } from "node:crypto";
import type { QuoteBreakdown, QuoteConfig, QuotePresentation } from "@contracts/quote";

/** 金额档：粗粒度区间（分），用于回答「历史报价区间」而不暴露精确金额。 */
export const AMOUNT_BANDS = [
  { label: "10 万以下", minCents: 0, maxCents: 10_000_000 },
  { label: "10–30 万", minCents: 10_000_000, maxCents: 30_000_000 },
  { label: "30–60 万", minCents: 30_000_000, maxCents: 60_000_000 },
  { label: "60–100 万", minCents: 60_000_000, maxCents: 100_000_000 },
  { label: "100–300 万", minCents: 100_000_000, maxCents: 300_000_000 },
  { label: "300 万以上", minCents: 300_000_000, maxCents: Number.MAX_SAFE_INTEGER },
] as const;

export type AmountBand = (typeof AMOUNT_BANDS)[number];

export function amountBandOf(totalCents: number | null | undefined): AmountBand {
  const value = typeof totalCents === "number" && Number.isFinite(totalCents) ? Math.max(0, totalCents) : 0;
  for (const band of AMOUNT_BANDS) {
    if (value < band.maxCents) return band;
  }
  return AMOUNT_BANDS[AMOUNT_BANDS.length - 1]!;
}

/** 同一客户稳定映射到同一个出域别名（不含原名的任何片段）。 */
export function customerAliasOf(customerName: string | null | undefined): string {
  const normalized = (customerName ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!normalized) return "客户-unknown";
  return `客户-${createHash("sha256").update(normalized).digest("hex").slice(0, 6)}`;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\+?86[-\s]?)?(?:1[3-9]\d{9}|0\d{2,3}-\d{7,8}|\d{3,4}-\d{7,8})/g;

/** 兜底脱敏：任何自由文本里出现的邮箱、手机号、座机号一律打码。 */
export function maskContactPii(text: string): string {
  return text
    .replace(EMAIL_RE, "【联系方式已隐去】")
    .replace(PHONE_RE, "【联系方式已隐去】");
}

/** 客户名出现处替换为别名（长名优先，避免子串残留）。 */
function maskCustomer(text: string, customerName: string | null | undefined, alias: string): string {
  const name = (customerName ?? "").trim();
  if (!name) return text;
  const esc = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(esc(name), "g"), alias);
}

const QUOTE_NO_RE = /\b(?:SZKT|QT)-[0-9A-Za-z-]+/g;
const CONTRACT_NO_RE = /\bCT-[0-9A-Za-z-]+/g;

/** 单号可关联客户，出域文本里统一隐去（内部 metadata 仍保留原值）。 */
export function maskBusinessNumbers(text: string): string {
  return text.replace(QUOTE_NO_RE, "报价单号（隐去）").replace(CONTRACT_NO_RE, "合同号（隐去）");
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function readText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 只保留客户端可见的说明；内部说明与成本字段直接丢弃。 */
function sanitizedLines(breakdown: QuoteBreakdown | null | undefined) {
  const lines = Array.isArray(breakdown?.lines) ? breakdown.lines : [];
  return lines
    .filter(line => !line.informational)
    .slice(0, 60)
    .map(line => ({
      label: line.label,
      category: line.category,
      quantity: readNumber(line.quantity),
      explanation: readText(line.explanation),
      /** 「金额档」而非 amountCents：区间粗粒度，不可反推。 */
      amountBand: amountBandOf(line.amountCents),
    }));
}

function configFacts(config: QuoteConfig | null | undefined): string[] {
  const facts: string[] = [];
  const mode = readText((config as { mode?: unknown } | null)?.mode);
  if (mode) facts.push(`报价模式：${mode === "project" ? "项目型" : "产品型"}`);
  const product = config as { editionKey?: unknown; seats?: unknown; termMonths?: unknown; projects?: unknown; storageGb?: unknown } | null;
  const edition = readText(product?.editionKey);
  if (edition) facts.push(`版本：${edition}`);
  const seats = readNumber(product?.seats);
  if (seats !== undefined) facts.push(`席位：${seats}`);
  const term = readNumber(product?.termMonths);
  if (term !== undefined) facts.push(`期限：${term} 个月`);
  const projects = readNumber(product?.projects);
  if (projects !== undefined) facts.push(`项目数：${projects}`);
  const storage = readNumber(product?.storageGb);
  if (storage !== undefined) facts.push(`存储：${storage} GB`);
  const phases = (config as { phases?: unknown } | null)?.phases;
  if (Array.isArray(phases) && phases.length) {
    facts.push(`阶段：${phases.map(phase => readText((phase as { name?: unknown }).name)).filter(Boolean).join(" / ")}`);
  }
  const taxMode = readText((config as { taxMode?: unknown } | null)?.taxMode);
  if (taxMode) facts.push(`税口径：${taxMode === "exclusive" ? "未税另计" : "含税"}`);
  const discount = readNumber((config as { manualDiscountPercent?: unknown } | null)?.manualDiscountPercent);
  if (discount !== undefined && discount > 0) facts.push(`人工折扣：${discount}%`);
  return facts;
}

function presentationFacts(presentation: QuotePresentation | null | undefined): string[] {
  if (!presentation) return [];
  // contactName / contactPhone / contactEmail / ownerPhone / ownerEmail 一律丢弃。
  const facts: string[] = [];
  const validUntil = readText(presentation.validUntil);
  if (validUntil) facts.push(`有效期至：${validUntil}`);
  const payment = readText(presentation.paymentTerms);
  if (payment) facts.push(`付款条件：${payment}`);
  const delivery = readText(presentation.deliveryScope);
  if (delivery) facts.push(`交付范围：${delivery}`);
  const notes = readText(presentation.notes);
  if (notes) facts.push(`备注：${notes}`);
  return facts;
}

export type SnapshotSource =
  | {
      kind: "quote_revision";
      quote: {
        id: number;
        quoteNo: string;
        title: string;
        customerName: string;
        customerGroupId: number | null;
        status: string;
        currency: string;
        presentationJson: QuotePresentation | null;
        updatedAt: Date | null;
      };
      revision: {
        revisionNo: number;
        changeNote: string | null;
        inputJson: QuoteConfig;
        breakdownJson: QuoteBreakdown;
        totalCents: number;
        contentHash: string;
        createdAt: Date | null;
      };
    }
  | {
      kind: "quote_contract";
      contract: {
        id: number;
        contractNo: string;
        quoteId: number;
        quoteNo: string;
        revisionNo: number;
        title: string;
        customerName: string;
        customerGroupId: number | null;
        status: string;
        statusNote: string | null;
        updatedAt: Date;
      };
      /** 金额档来自报价当前修订（合同自身不存金额）。 */
      amountCents: number | null;
    };

export type RenderedSnapshot = {
  docKey: string;
  sourceType: "quote_revision" | "quote_contract";
  quoteId: number | null;
  revisionNo: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  customerName: string | null;
  customerGroupId: number | null;
  customerAlias: string;
  status: string;
  amountBandLabel: string;
  amountBandMinCents: number;
  amountBandMaxCents: number;
  occurredAtMs: number;
  contentHash: string;
  body: string;
  metadata: Record<string, unknown>;
};

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_approval: "待审批",
  approved: "已批准待发送",
  sent: "已发送",
  accepted: "已成交",
  rejected: "已丢单",
  expired: "已过期",
  archived: "已归档",
  finalized: "已定稿",
  signed: "已签署",
  void: "已作废",
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

function dateText(value: Date | null | undefined): string {
  if (!value) return "未知时间";
  return value.toISOString().slice(0, 10);
}

function contentHashOf(parts: Array<string | number | null | undefined>): string {
  return createHash("sha256").update(parts.map(part => (part == null ? "" : String(part))).join("\u0001")).digest("hex").slice(0, 32);
}

/** 报价某修订 → 脱敏 Markdown 快照。 */
export function renderQuoteRevisionSnapshot(source: Extract<SnapshotSource, { kind: "quote_revision" }>): RenderedSnapshot {
  const { quote, revision } = source;
  const alias = customerAliasOf(quote.customerName);
  const band = amountBandOf(revision.totalCents);
  const lines = sanitizedLines(revision.breakdownJson);
  const flags = revision.breakdownJson?.flags;
  const requiresApproval = typeof flags?.requiresApproval === "boolean" ? flags.requiresApproval : undefined;

  const parts: string[] = [];
  parts.push(`# 报价 ${quote.title}（内部编号 ${quote.id}，第 ${revision.revisionNo} 修订）`);
  parts.push("");
  parts.push(`- 客户：${alias}`);
  parts.push(`- 报价状态：${statusLabel(quote.status)}`);
  parts.push(`- 金额档：${band.label}（含税口径，币种 ${quote.currency}）`);
  if (revision.changeNote) parts.push(`- 修订说明：${revision.changeNote}`);
  parts.push(`- 修订时间：${dateText(revision.createdAt)}`);
  if (requiresApproval !== undefined) parts.push(`- 触发审批：${requiresApproval ? "是（折扣或红线）" : "否"}`);
  parts.push(...configFacts(revision.inputJson).map(fact => `- ${fact}`));
  const presentation = presentationFacts(quote.presentationJson);
  if (presentation.length) {
    parts.push("");
    parts.push("## 对客口径");
    parts.push(...presentation.map(fact => `- ${fact}`));
  }
  parts.push("");
  parts.push("## 报价条目（对客口径，金额只给区间）");
  if (!lines.length) {
    parts.push("- 无明细条目");
  } else {
    for (const line of lines) {
      const quantity = line.quantity === undefined ? "" : ` ×${line.quantity}`;
      const explanation = line.explanation ? `：${line.explanation}` : "";
      parts.push(`- ${line.label}（${line.category}${quantity}，${line.amountBand.label}）${explanation}`);
    }
  }

  const body = maskBusinessNumbers(maskContactPii(maskCustomer(parts.join("\n"), quote.customerName, alias))).slice(0, 20_000);
  const metadata = {
    kind: "quote_revision",
    quoteId: quote.id,
    revisionNo: revision.revisionNo,
    status: quote.status,
    mode: readText((revision.inputJson as { mode?: unknown } | null)?.mode) ?? "product",
    currency: quote.currency,
    amountBand: band.label,
    requiresApproval: requiresApproval ?? null,
    lineCount: lines.length,
    occurredAt: revision.createdAt?.toISOString() ?? null,
  };
  return {
    docKey: `quote_revision:${quote.id}:${revision.revisionNo}`,
    sourceType: "quote_revision",
    quoteId: quote.id,
    revisionNo: revision.revisionNo,
    contractId: null,
    quoteNo: quote.quoteNo,
    contractNo: null,
    title: quote.title,
    customerName: quote.customerName,
    customerGroupId: quote.customerGroupId,
    customerAlias: alias,
    status: quote.status,
    amountBandLabel: band.label,
    amountBandMinCents: band.minCents,
    amountBandMaxCents: band.maxCents,
    occurredAtMs: (revision.createdAt ?? quote.updatedAt ?? new Date()).getTime(),
    contentHash: contentHashOf([body, revision.contentHash, quote.status]),
    body,
    metadata,
  };
}

/** 合同某状态 → 脱敏快照。合同不存金额，金额档从报价当前修订派生。 */
export function renderQuoteContractSnapshot(source: Extract<SnapshotSource, { kind: "quote_contract" }>): RenderedSnapshot {
  const { contract, amountCents } = source;
  const alias = customerAliasOf(contract.customerName);
  const band = amountBandOf(amountCents);
  const parts: string[] = [];
  parts.push(`# 合同 ${contract.title}（内部编号 ${contract.id}）`);
  parts.push("");
  parts.push(`- 客户：${alias}`);
  parts.push(`- 合同状态：${statusLabel(contract.status)}`);
  parts.push(`- 关联报价：内部编号 ${contract.quoteId} 第 ${contract.revisionNo} 修订`);
  parts.push(`- 金额档：${band.label}（金额随报价当前修订派生）`);
  parts.push(`- 状态备注：${contract.statusNote?.trim() || "无"}`);
  parts.push(`- 更新时间：${dateText(contract.updatedAt)}`);
  parts.push("");
  parts.push("## 口径说明");
  parts.push("- 合同正文法务条款不在知识库同步范围内（合同保密义务）。");
  parts.push("- 签署证据以线下签署文件为准，系统内仅记录状态。");

  const body = maskBusinessNumbers(maskContactPii(maskCustomer(parts.join("\n"), contract.customerName, alias))).slice(0, 20_000);
  const metadata = {
    kind: "quote_contract",
    contractId: contract.id,
    quoteId: contract.quoteId,
    revisionNo: contract.revisionNo,
    status: contract.status,
    amountBand: band.label,
    occurredAt: contract.updatedAt.toISOString(),
  };
  return {
    docKey: `quote_contract:${contract.id}`,
    sourceType: "quote_contract",
    quoteId: contract.quoteId,
    revisionNo: contract.revisionNo,
    contractId: contract.id,
    quoteNo: contract.quoteNo,
    contractNo: contract.contractNo,
    title: contract.title,
    customerName: contract.customerName,
    customerGroupId: contract.customerGroupId,
    customerAlias: alias,
    status: contract.status,
    amountBandLabel: band.label,
    amountBandMinCents: band.minCents,
    amountBandMaxCents: band.maxCents,
    occurredAtMs: contract.updatedAt.getTime(),
    contentHash: contentHashOf([body, contract.status, contract.statusNote]),
    body,
    metadata,
  };
}

/**
 * 切块：按段落合并到上限字符数。团队报价快照通常 1–3 块；
 * 空行分段避免把标题与正文切断，保证引用片段可读。
 */
export function chunkSnapshotBody(body: string, maxChars = 1_200): string[] {
  const paragraphs = body.split(/\n/);
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length + 1 > maxChars) {
      chunks.push(current.trim());
      current = paragraph;
    } else {
      current = current ? `${current}\n${paragraph}` : paragraph;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  // 单段超长（例如超长备注）硬切，避免整段超模型上下文。
  return chunks.flatMap(chunk =>
    chunk.length <= maxChars
      ? [chunk]
      : chunk.match(new RegExp(`[^\\n]{1,${maxChars}}`, "g")) ?? [chunk]
  ).filter(Boolean);
}

/** 出域前再兜底：模型上下文里的文本统一去单号 + 打码联系方式。 */
export function scrubForContext(text: string, customerAlias: string, customerName?: string | null): string {
  const masked = maskCustomer(text, customerName, customerAlias);
  return maskBusinessNumbers(maskContactPii(masked));
}
