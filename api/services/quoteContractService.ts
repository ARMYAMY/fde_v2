/**
 * 报价 → 合同初稿服务：装载报价 → 派生金额/明细 → 生成/读取/编辑/状态流转。
 * 金额全部来自后端报价版本（breakdownJson），合同不参与计价、不改变任何金额。
 * 正文编辑守卫与确认单一致：命中内部核算语义直接拒绝。
 */
import { TRPCError } from "@trpc/server";
import { createHash } from "node:crypto";
import { and, desc, eq, like, or, sql } from "drizzle-orm";
import { quotes, quoteRevisions, users } from "@db/schema";
import { formatCentsInChinese } from "@contracts/money";
import { clientQuoteLines, purchaseOrderLines, purchaseOrderTotals, type PurchaseOrderLineData, type PurchaseOrderTotalsData } from "@contracts/quoteExport";
import { QuotePresentationSchema, type QuoteBreakdown, type QuotePresentation } from "@contracts/quote";
import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TRANSITIONS,
  ContractContentSchema,
  LegacyContractContentSchema,
  QuoteContractDocumentSchema,
  type AcceptanceReport,
  type ContractContent,
  type ContractLine,
  type ContractListItem,
  type ContractMeta,
  type ContractStatus,
  type ListContractsInput,
  type ListContractsResult,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type PurchaseOrderTotals,
  type QuoteContractDocument,
} from "@contracts/quoteContract";
import { getDb, getSqliteClient } from "../queries/connection";
import { env } from "../lib/env";
import { enqueueMemoryJob } from "./openjiuwenMemoryJobs";
import { resolveOpenJiuwenDataLink } from "./openjiuwenConfig";
import { getQuoteDetail } from "./quoteService";
import { contractReadScopeFor, loadQuoteAccess } from "./quoteAccess";
import { canReadQuote } from "./quoteAccessPolicy";
import { moneyText, docDate } from "./quoteConfirmationService";
import { containsInternalTerm, sanitizeCustomerText } from "./quoteConfirmationRules";
import { contractClausesFromLegacy, loadCompanyProfile, loadContractTemplate } from "./quoteContractTemplate";
import { migrateQuoteContractSchema, migrateSignedContractSnapshots, migrateFinalizedContractSnapshots, quoteContracts } from "./quoteContractSchema";
import { migrateQuoteContractAiReviews } from "./quoteContractReviewSchema";
import { loadPermissionGrants } from "./permissionGrants";
import { PERMISSIONS, buildContractAbility } from "./quoteAccessPolicy";

export type ContractActor = { id: number; role: string; username?: string | null; displayName?: string | null; realName?: string | null };

export function contractSchema(): void {
  migrateQuoteContractSchema(getSqliteClient());
  migrateSignedContractSnapshots(getSqliteClient());
  migrateFinalizedContractSnapshots(getSqliteClient());
  migrateQuoteContractAiReviews(getSqliteClient());
}

type ContractRow = typeof quoteContracts.$inferSelect;
const editTokenOf = (row: ContractRow) => createHash("sha256").update(JSON.stringify([row.status, row.contentJson, row.revisionNo, row.statusNote])).digest("hex");
function draftEditToken(row: ContractRow, quote: Awaited<ReturnType<typeof getQuoteDetail>>["quote"]) {
  return createHash("sha256").update(JSON.stringify([editTokenOf(row), quote.currentRevisionNo, quote.presentationJson])).digest("hex");
}
function assertEditToken(expected: string, token?: string) {
  if (token !== undefined && token !== expected) throw new TRPCError({ code: "CONFLICT", message: "合同已被其他页面修改，请刷新后重新编辑" });
}

function contractNoPrefix(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `CT-${y}${m}${d}-`;
}

function nextContractNo(): string {
  const prefix = contractNoPrefix();
  const latest = getDb()
    .select({ contractNo: quoteContracts.contractNo })
    .from(quoteContracts)
    .where(like(quoteContracts.contractNo, `${prefix}%`))
    .orderBy(desc(quoteContracts.id))
    .limit(1)
    .get();
  const sequence = latest ? Number.parseInt(latest.contractNo.slice(prefix.length), 10) + 1 : 1;
  return `${prefix}${String(Number.isFinite(sequence) ? sequence : 1).padStart(4, "0")}`;
}

const PRESENTATION_MODE = "value_pack" as const;

/** 明细行派生：复用报价单对客口径（clientQuoteLines 模式 A：按模块打包）。 */
function contractLinesOf(breakdown: QuoteBreakdown): ContractLine[] {
  return clientQuoteLines(breakdown, PRESENTATION_MODE)
    .filter(line => !line.informational)
    .slice(0, 80)
    .map(line => ({
      key: line.key,
      label: line.label,
      workload: line.workload,
      amountText: moneyText(line.amountCents),
      explanation: line.explanation,
    }));
}

function amountsOf(breakdown: QuoteBreakdown | null): QuoteContractDocument["amounts"] {
  const totals = breakdown?.totals;
  return {
    subtotalText: totals ? moneyText(totals.subtotalCents) : "—",
    discountText: totals && totals.discountCents > 0 ? `- ${moneyText(totals.discountCents)}` : "无",
    taxText: totals ? moneyText(totals.taxCents) : "—",
    totalText: totals ? moneyText(totals.totalCents) : "—",
    totalChinese: totals ? formatCentsInChinese(totals.totalCents) || "" : "",
    currency: "CNY",
  };
}

function backgroundOf(title: string, presentation: QuotePresentation, customerName: string): string {
  const safeTitle = sanitizeCustomerText(title, title);
  const delivery = presentation.deliveryScope?.trim();
  const safeDelivery = delivery ? sanitizeCustomerText(delivery, "") : "";
  const base = `甲方（${customerName}）拟就「${safeTitle}」项目向乙方采购软硬件一体交付服务，双方经协商一致，以双方确认的报价单为计价依据签订本合同。`;
  const full = safeDelivery ? `${base}项目范围口径：${safeDelivery}` : base;
  return full.slice(0, 2000);
}

/** 合同业务信息默认值：服务期限留空（文档保留占位），税率按报价税目汇总，甲方联系人取报价联系人。 */
function defaultContractMeta(presentation?: QuotePresentation): ContractMeta {
  return {
    serviceStart: "",
    serviceEnd: "",
    invoiceTaxRate: "服务 6% / 硬件 13%",
    signingPlace: "北京市海淀区",
    copies: "肆",
    customerContactText: [presentation?.contactName, presentation?.contactPhone, presentation?.contactEmail].filter(Boolean).join(" · ").slice(0, 200),
    customerAddress: "",
  };
}

function defaultAcceptance() {
  return { resultText: "合格 / 不合格（需说明）：", remark: "" };
}

function quantityTextOf(value: number): string {
  if (!Number.isFinite(value)) return "1";
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
}

function sanitizeRemark(text: string): string {
  if (!text) return "";
  return containsInternalTerm(text) ? sanitizeCustomerText(text, "") : text;
}

function poLineOf(row: PurchaseOrderLineData): PurchaseOrderLine {
  return {
    key: row.key,
    group: row.group,
    productType: row.productType,
    label: row.label,
    quantityText: quantityTextOf(row.quantity),
    unitText: row.unitText,
    unitPriceText: moneyText(row.unitPriceCents),
    totalText: moneyText(row.amountCents),
    taxRateText: row.rateLabel,
    remark: sanitizeRemark(row.remark),
  };
}

function poTotalsOf(totals: PurchaseOrderTotalsData): PurchaseOrderTotals {
  return {
    taxRateText: totals.taxRateText,
    excludingTaxText: moneyText(totals.excludingTaxCents),
    taxText: moneyText(totals.taxCents),
    includingTaxText: moneyText(totals.includingTaxCents),
  };
}

/** 采购订单附件：两段表 + 交付信息；金额逐行派生自报价折后未税金额与实际税目税率。 */
function purchaseOrderOf(
  breakdown: QuoteBreakdown | null,
  presentation: QuotePresentation,
  company: { contactEmail: string | null; name: string },
): PurchaseOrder {
  const rows = breakdown ? purchaseOrderLines(breakdown) : [];
  const annual = rows.filter(row => row.group === "annual");
  const custom = rows.filter(row => row.group === "custom");
  const buyerEmail = presentation.contactEmail?.trim() || "以双方书面确认的邮箱为准";
  const sellerEmail = company.contactEmail || "以双方书面确认的邮箱为准";
  return {
    annualLines: annual.map(poLineOf),
    customLines: custom.map(poLineOf),
    annualTotals: poTotalsOf(purchaseOrderTotals(annual)),
    customTotals: poTotalsOf(purchaseOrderTotals(custom)),
    deliveryText: `软件及无实物交付方式为指定邮箱交付。双方通过本合同及采购订单中约定的指定联系人邮箱交付产品：甲方 ${buyerEmail}；乙方 ${sellerEmail}。`.slice(0, 500),
  };
}

function acceptanceReportOf(
  row: ContractRow,
  purchaseOrder: PurchaseOrder,
  acceptance: { resultText: string; remark: string },
): AcceptanceReport {
  const allLines = [...purchaseOrder.annualLines, ...purchaseOrder.customLines];
  const products = Array.from(new Set(allLines.map(line => line.productType)));
  const content = allLines
    .map(line => `${line.label}（${line.quantityText} ${line.unitText}）`)
    .join("；")
    .slice(0, 4000);
  return {
    contractName: `${row.title}（报价单 ${row.quoteNo}）`.slice(0, 320),
    contractNo: row.contractNo,
    serviceProduct: (products.length ? products.join("、") : "软件及技术服务").slice(0, 320),
    serviceContent: content || "以采购订单约定的服务内容为准",
    resultText: acceptance.resultText.slice(0, 2000),
    remark: acceptance.remark.slice(0, 2000),
  };
}

/** 兼容旧版（技术开发与服务合同 7 条条款）content_json：按语义迁移，不丢已编辑条款。 */
function migrateLegacyContent(raw: unknown): ContractContent | null {
  const legacy = LegacyContractContentSchema.safeParse(raw);
  if (!legacy.success) return null;
  const clauses = contractClausesFromLegacy(legacy.data.template);
  if (!clauses) return null;
  return {
    background: legacy.data.background,
    clauses,
    meta: defaultContractMeta(),
    acceptance: defaultAcceptance(),
  };
}

function parseContent(raw: unknown, fallback: () => ContractContent): ContractContent {
  const parsed = ContractContentSchema.safeParse(raw);
  if (parsed.success) {
    const content = parsed.data;
    // 旧草稿：服务期限曾存在 meta.serviceStart/serviceEnd（日期输入框），迁移进可手填的条款正文。
    const rawTerm = (raw as { clauses?: { serviceTerm?: unknown } } | null)?.clauses?.serviceTerm;
    if (rawTerm == null) {
      const start = content.meta.serviceStart.trim();
      const end = content.meta.serviceEnd.trim();
      if (start || end) {
        content.clauses.serviceTerm = `1. 服务期限：本合同项下服务期限为 ${start || "________"} 起至 ${end || "________"} 止。`;
      }
    }
    return content;
  }
  return migrateLegacyContent(raw) ?? fallback();
}

/** 草稿金额跟随当前报价；历史签署记录回退到其绑定版本，新签署记录优先读完整快照。 */
function loadContractDocument(row: ContractRow, actor: ContractActor, detail: Awaited<ReturnType<typeof getQuoteDetail>>, requireApproval = false): QuoteContractDocument {
  if (requireApproval && !detail.currentRevision?.approvalGate.canExport) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "报价成本不完整或尚未审批，不能正式导出合同" });
  }
  const quote = detail.quote;
  const presentation = QuotePresentationSchema.parse((quote.presentationJson ?? {}) as Record<string, unknown>);
  const breakdown = (detail.currentRevision?.breakdownJson ?? null) as QuoteBreakdown | null;
  const mode = breakdown?.mode ?? breakdown?.config.mode ?? "product";
  const fallback: () => ContractContent = () => ({
    background: backgroundOf(row.title, presentation, row.customerName),
    clauses: loadContractTemplate(),
    meta: defaultContractMeta(presentation),
    acceptance: defaultAcceptance(),
  });
  const ownerName = quote.ownerName || quote.ownerUsername || "-";
  const company = loadCompanyProfile();
  const content = parseContent(row.contentJson, fallback);
  const purchaseOrder = purchaseOrderOf(breakdown, presentation, company);
  const acceptance = acceptanceReportOf(row, purchaseOrder, content.acceptance);
  const editable = row.status === "draft" && (actor.role === "admin" || quote.ownerUserId === actor.id);
  return {
    id: row.id,
    contractNo: row.contractNo,
    quoteId: row.quoteId,
    quoteNo: row.quoteNo,
    revisionNo: detail.currentRevision?.revisionNo ?? row.revisionNo,
    title: row.title,
    customerName: row.customerName,
    status: row.status as ContractStatus,
    statusLabel: CONTRACT_STATUS_LABELS[row.status as ContractStatus] ?? row.status,
    statusNote: row.statusNote ?? null,
    ownerName,
    issuedOn: docDate(row.createdAt),
    validUntil: presentation.validUntil?.trim() || null,
    customer: {
      name: row.customerName,
      contactName: presentation.contactName?.trim() || null,
      contactPhone: presentation.contactPhone?.trim() || null,
      contactEmail: presentation.contactEmail?.trim() || null,
      address: null,
      taxNo: null,
      bankName: null,
      bankAccount: null,
      bankCode: null,
    },
    vendor: {
      name: company.name,
      contactName: company.contactName,
      contactPhone: company.contactPhone,
      contactEmail: company.contactEmail,
      address: company.address,
      taxNo: company.taxNo,
      bankName: company.bankName,
      bankAccount: company.bankAccount,
      bankCode: company.bankCode,
    },
    modeLabel: mode === "project" ? "项目型交付" : "产品 / 服务",
    priceModeLabel: breakdown?.config.taxMode === "exclusive" ? "未税单价 + 增值税" : "含税",
    lines: breakdown ? contractLinesOf(breakdown) : [],
    amounts: amountsOf(breakdown),
    deliveryText: presentation.deliveryScope?.trim() || "以双方确认的交付物清单为准",
    purchaseOrder,
    acceptance,
    content,
    editable,
    editToken: row.status === "draft" ? draftEditToken(row, quote) : editTokenOf(row),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function getRow(contractId: number): ContractRow {
  const row = getDb().select().from(quoteContracts).where(eq(quoteContracts.id, contractId)).limit(1).get();
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "合同不存在或无权访问" });
  return row;
}

function readContractSnapshot(row: ContractRow) {
  const table = row.status === "signed" ? "quote_contract_signed_snapshots" : "quote_contract_finalized_snapshots";
  const snapshot = getSqliteClient().prepare(`SELECT document_json AS document FROM ${table} WHERE contract_id=?`).get(row.id) as { document: string } | undefined;
  return snapshot ? QuoteContractDocumentSchema.parse(JSON.parse(snapshot.document)) : null;
}

/** 从报价生成合同初稿：每次生成新记录（同一报价可多次生成新版本）。 */
export async function createContractFromQuote(
  actor: ContractActor,
  input: { quoteId: number },
): Promise<{ contractId: number; contractNo: string }> {
  contractSchema();
  const detail = await getQuoteDetail(input.quoteId, { currentOnly: true });
  const quote = detail.quote;
  if (actor.role !== "admin" && quote.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以生成合同初稿" });
  }
  if (!detail.currentRevision) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "该报价还没有有效版本，不能生成合同" });
  }
  // 合同是对客承诺：报价未审批通过（含待审批、折扣/毛利触发审批）时不得生成合同，避免拿未批准的版本对外。
  const gate = detail.currentRevision.approvalGate;
  if (gate.costUnknown) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "报价内部成本未补齐，暂不能生成合同；请先补齐价目表成本后创建新修订" });
  }
  if (quote.status === "pending_approval" || (gate.requiresApproval && !gate.approved)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "报价尚未审批通过，暂不能生成合同；请先由管理员或指定审批人批准" });
  }
  const presentation = QuotePresentationSchema.parse((quote.presentationJson ?? {}) as Record<string, unknown>);
  const breakdown = detail.currentRevision.breakdownJson as QuoteBreakdown;
  const purchaseOrder = purchaseOrderOf(breakdown, presentation, loadCompanyProfile());
  const rates = [purchaseOrder.annualTotals.taxRateText, purchaseOrder.customTotals.taxRateText]
    .filter(text => text !== "以采购订单约定为准");
  const meta = { ...defaultContractMeta(presentation), invoiceTaxRate: Array.from(new Set(rates)).join(" / ") || defaultContractMeta(presentation).invoiceTaxRate };
  const content: ContractContent = {
    background: backgroundOf(quote.title, presentation, quote.customerName),
    clauses: loadContractTemplate(),
    meta,
    acceptance: defaultAcceptance(),
  };
  return getDb().transaction(() => {
    const contractNo = nextContractNo();
    const inserted = getDb()
      .insert(quoteContracts)
      .values({
        contractNo,
        quoteId: quote.id,
        quoteNo: quote.quoteNo,
        revisionNo: detail.currentRevision.revisionNo ?? 0,
        title: quote.title,
        customerName: quote.customerName,
        customerGroupId: quote.customerGroupId ?? null,
        status: "draft",
        statusNote: null,
        contentJson: content,
        createdBy: actor.id,
        updatedBy: actor.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: quoteContracts.id })
      .get();
    return { contractId: inserted.id, contractNo };
  }, { behavior: "immediate" });
}

export async function getQuoteContract(actor: ContractActor, contractId: number, requireApproval = false): Promise<QuoteContractDocument> {
  contractSchema();
  const row = getRow(contractId);
  // 合同继承报价的读权限：不可读统一 404，避免通过合同号探测报价是否存在。
  const access = await loadQuoteAccess(actor, row.quoteId);
  if (!canReadQuote(actor, access.quote, access.projectContext, access.grants)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "合同不存在或无权访问" });
  }
  const ability = buildContractAbility(actor, access.quote, access.projectContext, access.grants);
  const abilities = {
    canFinalize: ability.can("finalize", "Contract"),
    canSign: ability.can("sign", "Contract"),
    canManage: ability.can("update", "Contract"),
  };
  if (requireApproval && row.status === "void") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "已作废合同不能正式导出" });
  if (row.status === "signed" || row.status === "finalized") {
    const snapshot = readContractSnapshot(row);
    if (snapshot) return { ...snapshot, abilities };
    if (requireApproval && row.status === "finalized") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "旧合同缺少定稿快照，请退回草稿重新定稿" });
  }
  const detail = await getQuoteDetail(row.quoteId, { currentOnly: true, revisionNo: row.status === "signed" ? row.revisionNo : undefined, allowDeleted: !requireApproval || row.status === "signed" });
  const doc = loadContractDocument(row, actor, detail, requireApproval);
  return { ...doc, abilities };
}

/** 列表：金额/负责人从 quotes/users 关联派生，主表分页；只返回当前账号可读的报价对应合同。 */
export async function listContracts(actor: ContractActor, input: ListContractsInput): Promise<ListContractsResult> {
  contractSchema();
  const conditions = [];
  const scope = await contractReadScopeFor(actor);
  if (scope) conditions.push(scope);
  if (input.status) conditions.push(eq(quoteContracts.status, input.status));
  if (input.search) {
    // 与报价列表同口径：保留用户输入的 %/_ 字面量并转义，避免通配符吞字或反斜杠改变语义。
    const needle = `%${input.search.replace(/[\\%_]/g, "\\$&")}%`;
    conditions.push(
      or(
        sql`${quoteContracts.contractNo} LIKE ${needle} ESCAPE '\\'`,
        sql`${quoteContracts.customerName} LIKE ${needle} ESCAPE '\\'`,
        sql`${quoteContracts.quoteNo} LIKE ${needle} ESCAPE '\\'`,
        sql`${quoteContracts.title} LIKE ${needle} ESCAPE '\\'`,
      )!,
    );
  }
  const cursorId = typeof input.cursor === "number" ? input.cursor : null;
  if (cursorId) conditions.push(sql`${quoteContracts.id} < ${cursorId}`);
  const rows = getDb()
    .select({
      row: {
        id: quoteContracts.id, contractNo: quoteContracts.contractNo,
        quoteId: quoteContracts.quoteId, quoteNo: quoteContracts.quoteNo,
        title: quoteContracts.title, customerName: quoteContracts.customerName,
        status: quoteContracts.status, updatedAt: quoteContracts.updatedAt,
      },
      totalCents: sql<number | null>`case when ${quoteContracts.status} IN ('finalized','signed') then ${quoteRevisions.totalCents} else ${quotes.totalCents} end`,
      ownerName: sql<string | null>`coalesce(${users.realName}, ${users.displayName})`,
      ownerRealName: users.realName,
      ownerUsername: users.username,
    })
    .from(quoteContracts)
    .leftJoin(quotes, eq(quoteContracts.quoteId, quotes.id))
    .leftJoin(quoteRevisions, and(eq(quoteRevisions.quoteId, quoteContracts.quoteId), eq(quoteRevisions.revisionNo, quoteContracts.revisionNo)))
    .leftJoin(users, eq(quotes.ownerUserId, users.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(quoteContracts.id))
    .limit(input.limit + 1)
    .all();
  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const items: ContractListItem[] = page.map(entry => ({
    id: entry.row.id,
    contractNo: entry.row.contractNo,
    quoteId: entry.row.quoteId,
    quoteNo: entry.row.quoteNo,
    title: entry.row.title,
    customerName: entry.row.customerName,
    status: entry.row.status as ContractStatus,
    statusLabel: CONTRACT_STATUS_LABELS[entry.row.status as ContractStatus] ?? entry.row.status,
    totalText: entry.totalCents != null ? moneyText(entry.totalCents) : "—",
    ownerName: entry.ownerName || entry.ownerUsername || "-",
    updatedAt: new Date(entry.row.updatedAt).toISOString(),
  }));
  return { items, nextCursor: hasMore && page.length ? page[page.length - 1].row.id : null };
}

/** 保存合同正文（仅草稿可编辑）。 */
export async function saveContractDraft(actor: ContractActor, input: { contractId: number; content: ContractContent; editToken?: string }) {
  contractSchema();
  const row = getRow(input.contractId);
  const { quote } = await getQuoteDetail(row.quoteId, { currentOnly: true, allowDeleted: true });
  if (actor.role !== "admin" && quote.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以修改合同初稿" });
  }
  if (row.status !== "draft") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `合同已${CONTRACT_STATUS_LABELS[row.status as ContractStatus]}，正文已锁定`,
    });
  }
  assertEditToken(draftEditToken(row, quote), input.editToken);
  const parsed = ContractContentSchema.parse(input.content);
  const texts = [
    parsed.background,
    ...Object.values(parsed.clauses),
    ...Object.values(parsed.meta),
    parsed.acceptance.resultText,
    parsed.acceptance.remark,
  ];
  for (const text of texts) {
    const hit = containsInternalTerm(text);
    if (hit) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `合同正文不能包含内部核算信息（命中「${hit}」），请改为对客表述`,
      });
    }
  }
  const result = getDb()
    .update(quoteContracts)
    .set({ contentJson: parsed, updatedBy: actor.id, updatedAt: new Date() })
    .where(and(eq(quoteContracts.id, input.contractId), eq(quoteContracts.status, row.status), eq(quoteContracts.contentJson, row.contentJson), actor.role === "admin" ? undefined : sql`EXISTS (SELECT 1 FROM ${quotes} WHERE ${quotes.id}=${quoteContracts.quoteId} AND ${quotes.ownerUserId}=${actor.id})`))
    .run();
  if (!result.changes) throw new TRPCError({ code: "CONFLICT", message: "合同已被其他操作修改，请刷新后重试" });
  return { savedAt: new Date().toISOString() };
}

/** 状态流转（状态机守卫：draft→finalized/void；finalized→signed/draft/void；signed/void 终态）。 */
export async function changeContractStatus(
  actor: ContractActor,
  input: { contractId: number; status: ContractStatus; note?: string; editToken?: string },
) {
  contractSchema();
  const row = getRow(input.contractId);
  const advancing = input.status === "finalized" || input.status === "signed";
  const detail = await getQuoteDetail(row.quoteId, { currentOnly: true, allowDeleted: !advancing });
  const grants = await loadPermissionGrants(actor.id);
  // 定稿/签署可授予“指定审批人”；退回草稿、作废仍只属于报价负责人/管理员。
  const grantedAdvance = advancing && grants.has(PERMISSIONS.contractFinalize);
  if (actor.role !== "admin" && detail.quote.ownerUserId !== actor.id && !grantedAdvance) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人、管理员或指定审批人可以变更合同状态" });
  }
  assertEditToken(row.status === "draft" ? draftEditToken(row, detail.quote) : editTokenOf(row), input.editToken);
  const allowed = CONTRACT_STATUS_TRANSITIONS[row.status as ContractStatus] ?? [];
  if (!allowed.includes(input.status)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `合同状态「${CONTRACT_STATUS_LABELS[row.status as ContractStatus]}」不能变更为「${CONTRACT_STATUS_LABELS[input.status]}」`,
    });
  }
  if (input.status === "finalized" && !detail.currentRevision?.approvalGate.canExport) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "报价成本不完整或尚未审批，不能定稿合同" });
  }
  const finalized = input.status === "finalized" ? loadContractDocument(row, actor, detail, true) : null;
  const signed = input.status === "signed" ? readContractSnapshot(row) : null;
  if (input.status === "signed" && !signed) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "旧合同缺少定稿快照，请退回草稿重新定稿" });
  }
  const result = getDb().transaction(tx => {
    const current = tx.select({ owner: quotes.ownerUserId, deleted: quotes.deletedAt, revision: quotes.currentRevisionNo, presentation: quotes.presentationJson })
      .from(quotes).where(eq(quotes.id, row.quoteId)).get();
    if (!current) throw new TRPCError({ code: "CONFLICT", message: "关联报价已变化，请刷新后重试" });
    const canWrite = actor.role === "admin" || current.owner === actor.id || (advancing && grants.has(PERMISSIONS.contractFinalize));
    if (!canWrite || (advancing && current.deleted)
      || (finalized && (current.revision !== detail.quote.currentRevisionNo || JSON.stringify(current.presentation) !== JSON.stringify(detail.quote.presentationJson)))) {
      throw new TRPCError({ code: "CONFLICT", message: "关联报价已变化或有新的并发修改，请刷新后重试" });
    }
    const snapshot = finalized ?? signed;
    const changedAt = new Date();
    const revisionNo = snapshot?.revisionNo ?? row.revisionNo;
    const statusNote = input.note?.trim() || null;
    const result = tx.update(quoteContracts)
      .set({ status: input.status, revisionNo, statusNote, updatedBy: actor.id, updatedAt: changedAt })
      .where(and(eq(quoteContracts.id, input.contractId), eq(quoteContracts.status, row.status), eq(quoteContracts.contentJson, row.contentJson), eq(quoteContracts.revisionNo, row.revisionNo), sql`${quoteContracts.statusNote} IS ${row.statusNote}`))
      .run();
    if (!result.changes) throw new TRPCError({ code: "CONFLICT", message: "合同状态已变化，请刷新后重试" });
    const sqlite = getSqliteClient();
    if (snapshot) {
      const document = { ...snapshot, status: input.status, statusLabel: CONTRACT_STATUS_LABELS[input.status], statusNote, editable: false, editToken: editTokenOf({ ...row, status: input.status, revisionNo, statusNote }), updatedAt: changedAt.toISOString() };
      const table = signed ? "quote_contract_signed_snapshots" : "quote_contract_finalized_snapshots";
      sqlite.prepare(`INSERT OR REPLACE INTO ${table} (contract_id, document_json) VALUES (?, ?)`).run(row.id, JSON.stringify(document));
    }
    if (row.status === "finalized") sqlite.prepare("DELETE FROM quote_contract_finalized_snapshots WHERE contract_id=?").run(row.id);
    return { status: input.status, changedAt: changedAt.toISOString() };
  }, { behavior: "immediate" });
  // 合同定稿/签署后异步沉淀到中台记忆库；失败不影响业务事务。
  const memoryLink = resolveOpenJiuwenDataLink();
  if (env.featureOpenjiuwenMemoryAuto && memoryLink.memoryAgentShortCode && memoryLink.memoryRepositoryId && (input.status === "finalized" || input.status === "signed")) {
    try {
      enqueueMemoryJob({ sourceType: "contract", contractId: row.id, status: input.status });
    } catch (error) {
      console.warn("oj_memory_enqueue_failed", error instanceof Error ? error.message : "");
    }
  }
  return result;
}

/** 从同一报价重新生成新版本（新记录，旧记录保留）。 */
export async function regenerateFromQuote(actor: ContractActor, input: { quoteId: number }) {
  return createContractFromQuote(actor, input);
}

/** 供导出路由直接取行（不做文档派生）。 */
export function contractRowOf(contractId: number): ContractRow | null {
  contractSchema();
  return getDb().select().from(quoteContracts).where(eq(quoteContracts.id, contractId)).limit(1).get() ?? null;
}
