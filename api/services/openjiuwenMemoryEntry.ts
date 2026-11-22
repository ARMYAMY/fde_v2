/**
 * 记忆条目渲染：只从服务端已确认的报价/合同数据派生，不信任模型自由文本。
 * 出域前统一做客户别名、单号隐去、PII 打码与内部术语过滤；
 * 成本、毛利、红线、精确金额、人天/费率、合同条款全文一律不得出现。
 */
import { getSqliteClient } from "../queries/connection";
import { amountBandOf, customerAliasOf, maskBusinessNumbers, scrubForContext } from "./openjiuwenKbSanitizer";
import { containsInternalTerm, sanitizeCustomerText } from "./quoteConfirmationRules";

const STATUS_LABELS: Record<string, string> = {
  sent: "已报价",
  accepted: "已成交",
  rejected: "丢单",
  expired: "已过期",
  archived: "已归档",
  finalized: "已定稿",
  signed: "已签署",
};

function dateLabel(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseJson<T>(raw: unknown): T | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const SAFE_FALLBACK = "具体口径以双方确认后的书面文件为准。";

/** 自由文本出域：单号隐去 → 客户名换别名 → PII 打码 → 内部术语分句过滤。 */
export function sanitizeMemoryText(raw: string | null | undefined, alias: string, customerName: string | null, maxChars: number): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const scrubbed = sanitizeCustomerText(scrubForContext(maskBusinessNumbers(value), alias, customerName)).replace(/\s+/g, " ").trim();
  if (!scrubbed || scrubbed === SAFE_FALLBACK || containsInternalTerm(scrubbed)) return null;
  return scrubbed.slice(0, maxChars);
}

type QuoteRow = {
  id: number;
  quoteNo: string;
  title: string;
  customerName: string;
  status: string;
  currency: string;
  presentationJson: string | null;
  currentRevisionNo: number;
};

type RevisionRow = { revisionNo: number; inputJson: string | null; totalCents: number };

function loadQuote(quoteId: number): QuoteRow | null {
  return (getSqliteClient()
    .prepare(
      `SELECT id, quote_no AS quoteNo, title, customer_name AS customerName, status, currency,
              presentation_json AS presentationJson, current_revision_no AS currentRevisionNo
         FROM quotes WHERE id = ?`
    )
    .get(quoteId) as QuoteRow | undefined) ?? null;
}

function loadRevision(quoteId: number, revisionNo: number): RevisionRow | null {
  return (getSqliteClient()
    .prepare(
      `SELECT revision_no AS revisionNo, input_json AS inputJson, total_cents AS totalCents
         FROM quote_revisions WHERE quote_id = ? AND revision_no = ?`
    )
    .get(quoteId, revisionNo) as RevisionRow | undefined) ?? null;
}

function scopeNames(config: Record<string, unknown> | null, alias: string, customerName: string | null): string[] {
  if (!config) return [];
  const rawNames: string[] = [];
  const mixed = config.mixedItems;
  if (Array.isArray(mixed)) {
    for (const item of mixed) {
      const name = item && typeof item === "object" ? (item as { name?: unknown }).name : null;
      if (typeof name === "string" && name.trim()) rawNames.push(name.trim());
    }
  } else if (Array.isArray(config.phases)) {
    for (const phase of config.phases) {
      const name = phase && typeof phase === "object" ? (phase as { name?: unknown }).name : null;
      if (typeof name === "string" && name.trim()) rawNames.push(name.trim());
    }
  }
  return rawNames
    .map(name => sanitizeMemoryText(name, alias, customerName, 40))
    .filter((name): name is string => !!name)
    .slice(0, 6);
}

/** 报价记忆：title + 客户别名 + 金额档 + 状态 + 交付范围 + 付款/交付口径。 */
export function buildQuoteMemoryEntry(quoteId: number, revisionNo: number | null): string | null {
  const quote = loadQuote(quoteId);
  if (!quote) return null;
  const revision = loadRevision(quoteId, revisionNo ?? quote.currentRevisionNo);
  if (!revision) return null;
  const alias = customerAliasOf(quote.customerName);
  const config = parseJson<Record<string, unknown>>(revision.inputJson);
  const presentation = parseJson<Record<string, unknown>>(quote.presentationJson);

  const title = sanitizeMemoryText(quote.title, alias, quote.customerName, 60) ?? "报价单";
  const status = STATUS_LABELS[quote.status] ?? quote.status;
  const band = amountBandOf(revision.totalCents).label;
  const taxMode = config?.taxMode === "exclusive" ? "未税" : "含税";
  const scope = scopeNames(config, alias, quote.customerName);
  const payment = sanitizeMemoryText(typeof presentation?.paymentTerms === "string" ? presentation.paymentTerms : null, alias, quote.customerName, 120);
  const delivery = sanitizeMemoryText(typeof presentation?.deliveryScope === "string" ? presentation.deliveryScope : null, alias, quote.customerName, 120);

  const parts = [
    `FDE报价口径（${dateLabel()}）`,
    `${title}（客户 ${alias}，金额档 ${band}）`,
    `状态：${status}`,
    scope.length ? `交付范围：${scope.join("、")}` : null,
    payment ? `付款：${payment}` : null,
    delivery ? `交付：${delivery}` : null,
    "来源：本次报价与 FDE 价目表",
    `适用条件：${taxMode}口径，具体金额与条款以对客文件为准`,
  ].filter((part): part is string => !!part);
  return parts.join("；").slice(0, 380);
}

type ContractRow = {
  id: number;
  contractNo: string;
  quoteId: number;
  revisionNo: number | null;
  title: string;
  customerName: string;
  status: string;
};

function loadContract(contractId: number): ContractRow | null {
  return (getSqliteClient()
    .prepare(
      `SELECT id, contract_no AS contractNo, quote_id AS quoteId, revision_no AS revisionNo,
              title, customer_name AS customerName, status
         FROM quote_contracts WHERE id = ?`
    )
    .get(contractId) as ContractRow | undefined) ?? null;
}

/** 合同记忆：只写标题/客户别名/金额档/状态，不写条款正文、金额与双方主体。 */
export function buildContractMemoryEntry(contractId: number): string | null {
  const contract = loadContract(contractId);
  if (!contract) return null;
  const quote = loadQuote(contract.quoteId);
  const revision = quote ? loadRevision(contract.quoteId, contract.revisionNo ?? quote.currentRevisionNo) : null;
  const alias = customerAliasOf(contract.customerName || quote?.customerName || null);
  const title = sanitizeMemoryText(contract.title, alias, contract.customerName, 60);
  if (!title) return null;
  const status = STATUS_LABELS[contract.status] ?? contract.status;
  const band = revision ? amountBandOf(revision.totalCents).label : null;
  const parts = [
    `FDE合同口径（${dateLabel()}）`,
    `${title}（客户 ${alias}${band ? `，金额档 ${band}` : ""}）`,
    `状态：${status}`,
    "来源：已定稿/签署合同与对应报价版本",
    "适用条件：以双方签署的书面合同为准",
  ];
  return parts.join("；").slice(0, 300);
}
