/**
 * 客户确认单服务：装载报价 → 生成/读取确认事项 → 摘要与双方信息。
 * 金额全部来自后端报价版本（breakdownJson），确认单不参与计价、不改变任何金额。
 */
import { TRPCError } from "@trpc/server";
import { desc, eq } from "drizzle-orm";
import { formatCentsDecimal, formatCentsInChinese } from "@contracts/money";
import { QUOTE_STATUS_LABELS, QuotePresentationSchema, type QuoteBreakdown, type QuotePresentation, type QuoteStatus } from "@contracts/quote";
import {
  ConfirmationItemsSchema,
  type ConfirmationItem,
  type ConfirmationParty,
  type ConfirmationSummary,
  type QuoteConfirmationDocument,
} from "@contracts/quoteConfirmation";
import { getDb, getSqliteClient } from "../queries/connection";
import { getCompanyProfile } from "./companyProfile";
import { quoteConfirmationDocs, migrateQuoteConfirmationSchema, quoteConfirmationSends } from "./quoteConfirmationSchema";
import { containsInternalTerm, generateConfirmationItems, type GeneratorInput } from "./quoteConfirmationRules";
import { getQuoteDetail } from "./quoteService";

export const VENDOR_PARTY: ConfirmationParty = {
  name: "神州数码集团 · 神州鲲泰 · FDE 技术交付中心",
  contactName: null,
  contactPhone: null,
  contactEmail: null,
};
export const VENDOR_FOOTER = "神州数码集团 · 神州鲲泰 · FDE 技术交付中心";

/**
 * 系统级公司（乙方）单一事实来源：确认单系列（docx/pdf/mail/copy）统一从这里取值。
 * 未配置时与历史硬编码行为完全一致（quote_settings 缺省回落默认值）。
 */
export function vendorPartyFromProfile(): ConfirmationParty {
  const profile = getCompanyProfile();
  return {
    name: profile.fullName,
    contactName: null,
    contactPhone: profile.defaultOwnerPhone || null,
    contactEmail: profile.defaultOwnerEmail || null,
  };
}
export const DEFAULT_REPLY_DAYS = 7;

export type ConfirmationActor = { id: number; role: string };

export function confirmationSchema(): void {
  migrateQuoteConfirmationSchema(getSqliteClient());
}

export function moneyText(cents: number): string {
  const [whole, fraction] = formatCentsDecimal(cents).split(".");
  const negative = whole.startsWith("-");
  const digits = (negative ? whole.slice(1) : whole).replace(/^0+(?=\d)/, "");
  return `${negative ? "-" : ""}¥${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

export function docDate(value: Date | string | number | null | undefined): string {
  if (value == null || value === "") return "-";
  const date = typeof value === "number" ? new Date(value < 10_000_000_000 ? value * 1000 : value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${date.getFullYear()} 年 ${String(date.getMonth() + 1).padStart(2, "0")} 月 ${String(date.getDate()).padStart(2, "0")} 日`;
}

function addDays(value: Date, days: number): Date {
  const next = new Date(value.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/[./]/g, "-");
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** 工期口径：优先使用报价呈现里客户可见的交付范围说明，否则留待确认。 */
export function workloadText(breakdown: QuoteBreakdown | null, presentation: QuotePresentation): string {
  const config = breakdown?.config;
  if (!config) return "以双方确认的排期为准";
  if (config.mode === "product") {
    return `席位 ${config.seats} 个 · 存储 ${config.storageGb} GB · 项目 ${config.projects} 个 · 服务期 ${config.termMonths} 个月`;
  }
  const items = config.mixedItems ?? [];
  if (items.length) {
    const days = items.filter(item => item.kind === "custom" || item.kind === "training").reduce((sum, item) => sum + item.days * item.factor, 0);
    const outsourced = items.filter(item => item.kind === "outsourcing");
    const parts: string[] = [];
    if (days > 0) parts.push(`有效工作量 ${Math.round(days * 10) / 10} 人天`);
    for (const item of outsourced) parts.push(`驻场 ${item.headcount} 人 × ${item.months} 个月`);
    if (items.some(item => item.kind === "hardware")) parts.push("含硬件代采");
    if (parts.length) return parts.join(" · ");
  }
  const legacyDays = config.phases.reduce(
    (sum, phase) => sum + phase.lines.reduce((lineSum, line) => lineSum + line.days, 0),
    0,
  );
  if (legacyDays > 0) return `有效工作量 ${legacyDays} 人天`;
  return presentation.deliveryScope ?? "以双方确认的排期为准";
}

export function summaryOf(
  breakdown: QuoteBreakdown | null,
  presentation: QuotePresentation,
  revisionNo: number,
): ConfirmationSummary {
  const totals = breakdown?.totals;
  const priceModeLabel = breakdown?.config.taxMode === "exclusive" ? "未税单价 + 增值税" : "含税";
  if (!totals) {
    return {
      mode: "product", modeLabel: "产品 / 服务报价", priceModeLabel, revisionNo,
      priceBookVersion: breakdown?.priceBookVersion ?? 0, subtotalText: "—", discountText: "—",
      taxText: "—", totalText: "—", totalChinese: "", currency: "CNY",
      validUntil: presentation.validUntil?.trim() || null, workloadText: workloadText(breakdown, presentation),
      deliveryText: presentation.deliveryScope?.trim() || "详见「交付周期与里程碑」", lineCount: 0, highlights: [],
    };
  }
  const mode = breakdown?.mode ?? breakdown?.config.mode ?? "product";
  const highlights: string[] = [];
  if (breakdown?.config.mode === "project") {
    const items = breakdown.config.mixedItems ?? [];
    for (const item of items.slice(0, 6)) highlights.push(item.name);
    if (items.length > 6) highlights.push(`等 ${items.length} 项交付内容`);
  } else {
    for (const line of breakdown?.lines.slice(0, 6) ?? []) highlights.push(line.label);
  }
  return {
    mode,
    modeLabel: mode === "project" ? "项目型交付报价" : "产品 / 服务报价",
    priceModeLabel,
    revisionNo,
    priceBookVersion: breakdown?.priceBookVersion ?? 0,
    subtotalText: moneyText(totals.subtotalCents),
    discountText: totals.discountCents > 0 ? `- ${moneyText(totals.discountCents)}` : "无",
    taxText: moneyText(totals.taxCents),
    totalText: moneyText(totals.totalCents),
    totalChinese: formatCentsInChinese(totals.totalCents) || "",
    currency: "CNY",
    validUntil: presentation.validUntil?.trim() || null,
    workloadText: workloadText(breakdown, presentation),
    deliveryText: presentation.deliveryScope?.trim() || "详见「交付周期与里程碑」",
    lineCount: breakdown?.lines.length ?? 0,
    highlights: highlights.slice(0, 12),
  };
}

export type LoadedConfirmation = QuoteConfirmationDocument & {
  breakdown: QuoteBreakdown | null;
  presentation: QuotePresentation;
  ownerUserId: number;
  deletedAt: Date | null;
  /** 与报价单/合同导出同一口径的审批闸门：未批准/成本未知时禁止对客外发。 */
  approvalGate: { canExport: boolean; reasons: string[] } | null;
};

export async function loadQuoteConfirmation(quoteId: number): Promise<LoadedConfirmation> {
  confirmationSchema();
  const detail = await getQuoteDetail(quoteId, { currentOnly: true, allowDeleted: true });
  const quote = detail.quote;
  const revision = detail.currentRevision;
  const presentation = QuotePresentationSchema.parse((quote.presentationJson ?? {}) as Record<string, unknown>);
  const breakdown = (revision?.breakdownJson ?? null) as QuoteBreakdown | null;
  const revisionNo = revision?.revisionNo ?? 0;
  const ownerName = quote.ownerName || quote.ownerUsername || "-";
  const issued = new Date(quote.createdAt ?? Date.now());
  const validUntilDate = parseDate(presentation.validUntil);
  const replyDays = validUntilDate
    ? Math.min(90, Math.max(1, Math.round((validUntilDate.getTime() - issued.getTime()) / 86_400_000)))
    : DEFAULT_REPLY_DAYS;
  const replyDeadlineDate = validUntilDate && validUntilDate > issued ? validUntilDate : addDays(issued, DEFAULT_REPLY_DAYS);

  const summary = summaryOf(breakdown, presentation, revisionNo);
  const saved = getDb()
    .select()
    .from(quoteConfirmationDocs)
    .where(eq(quoteConfirmationDocs.quoteId, quoteId))
    .get();

  let items: ConfirmationItem[] = [];
  let itemsEdited = false;
  if (saved && saved.revisionNo === revisionNo) {
    const parsed = ConfirmationItemsSchema.safeParse(saved.itemsJson);
    items = parsed.success ? parsed.data : [];
    itemsEdited = parsed.success && parsed.data.length > 0;
  }
  if (!itemsEdited) {
    const input: GeneratorInput = {
      quote: { quoteNo: quote.quoteNo, title: quote.title, customerName: quote.customerName, status: quote.status },
      revision: revision ? { revisionNo, breakdownJson: breakdown as QuoteBreakdown } : null,
      presentation,
      totalText: summary.totalText,
      priceModeLabel: summary.priceModeLabel,
      validUntil: summary.validUntil,
      customerName: quote.customerName,
    };
    items = generateConfirmationItems(input, presentation);
  }

  const vendor: ConfirmationParty = {
    ...VENDOR_PARTY,
    contactName: presentation.contactName?.trim() || ownerName,
    contactPhone: presentation.contactPhone?.trim() || null,
    contactEmail: presentation.contactEmail?.trim() || null,
  };

  return {
    quoteId: quote.id,
    quoteNo: quote.quoteNo,
    title: quote.title,
    customerName: quote.customerName,
    status: quote.status,
    statusLabel: QUOTE_STATUS_LABELS[quote.status as QuoteStatus] ?? quote.status,
    ownerName,
    issuedOn: docDate(quote.createdAt),
    generatedAt: new Date().toISOString(),
    replyDeadline: docDate(replyDeadlineDate),
    replyDeadlineDays: replyDays,
    customer: { name: quote.customerName, contactName: null, contactPhone: null, contactEmail: null },
    vendor,
    summary,
    items,
    itemsEdited,
    savedAt: saved ? new Date(saved.updatedAt).toISOString() : null,
    breakdown,
    presentation,
    ownerUserId: quote.ownerUserId,
    deletedAt: quote.deletedAt ?? null,
    approvalGate: revision?.approvalGate
      ? { canExport: revision.approvalGate.canExport, reasons: [...revision.approvalGate.reasons] }
      : null,
  };
}

/** 保存（覆盖）确认事项：仅允许报价负责人或管理员；命中内部语义直接拒绝。 */
export async function saveQuoteConfirmationItems(
  actor: ConfirmationActor & { displayName?: string | null },
  input: { quoteId: number; items: ConfirmationItem[] },
) {
  confirmationSchema();
  const detail = await getQuoteDetail(input.quoteId, { currentOnly: true, allowDeleted: true });
  if (actor.role !== "admin" && detail.quote.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以修改客户确认单" });
  }
  const parsed = ConfirmationItemsSchema.safeParse(input.items);
  if (!parsed.success) {
    throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error.issues[0]?.message ?? "确认事项格式不正确" });
  }
  const seen = new Set<string>();
  for (const item of parsed.data) {
    const hit = containsInternalTerm(`${item.topic}${item.question}${item.assumption}${item.placeholder ?? ""}`);
    if (hit) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `客户确认单不能包含内部核算信息（命中「${hit}」），请改为对客表述`,
      });
    }
    if (seen.has(item.id)) throw new TRPCError({ code: "BAD_REQUEST", message: "确认事项编号重复" });
    seen.add(item.id);
  }
  const existing = getDb().select().from(quoteConfirmationDocs).where(eq(quoteConfirmationDocs.quoteId, input.quoteId)).get();
  getDb()
    .insert(quoteConfirmationDocs)
    .values({
      quoteId: input.quoteId,
      quoteNo: detail.quote.quoteNo,
      revisionNo: detail.currentRevision?.revisionNo ?? 0,
      itemsJson: parsed.data,
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: quoteConfirmationDocs.quoteId,
      set: {
        itemsJson: parsed.data,
        revisionNo: detail.currentRevision?.revisionNo ?? 0,
        updatedBy: actor.id,
        updatedAt: new Date(),
        quoteNo: detail.quote.quoteNo,
      },
    })
    .run();
  return { saved: parsed.data.length, replaced: Boolean(existing) };
}

/** 恢复自动生成（删除人工覆盖）。 */
export async function resetQuoteConfirmationItems(actor: ConfirmationActor, quoteId: number) {
  confirmationSchema();
  const detail = await getQuoteDetail(quoteId, { currentOnly: true, allowDeleted: true });
  if (actor.role !== "admin" && detail.quote.ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以修改客户确认单" });
  }
  getDb().delete(quoteConfirmationDocs).where(eq(quoteConfirmationDocs.quoteId, quoteId)).run();
  return { reset: true };
}

export function listConfirmationSends(quoteId: number) {
  confirmationSchema();
  return getDb()
    .select()
    .from(quoteConfirmationSends)
    .where(eq(quoteConfirmationSends.quoteId, quoteId))
    .orderBy(desc(quoteConfirmationSends.id))
    .limit(20)
    .all()
    .map(row => ({
      id: row.id,
      quoteNo: row.quoteNo,
      revisionNo: row.revisionNo,
      recipientCount: row.recipientCount,
      attachmentKinds: row.attachmentKindsJson,
      status: row.status as "sent" | "failed",
      error: row.errorText ?? null,
      actorName: "",
      createdAt: new Date(row.createdAt).toISOString(),
    }));
}

export function recordConfirmationSend(row: {
  quoteId: number;
  quoteNo: string;
  revisionNo: number;
  recipients: string[];
  cc: string[];
  attachmentKinds: string[];
  status: "sent" | "failed";
  error?: string | null;
  actorUserId: number;
}) {
  confirmationSchema();
  getDb()
    .insert(quoteConfirmationSends)
    .values({
      quoteId: row.quoteId,
      quoteNo: row.quoteNo,
      revisionNo: row.revisionNo,
      recipientCount: row.recipients.length,
      recipientsJson: row.recipients,
      ccJson: row.cc,
      attachmentKindsJson: row.attachmentKinds,
      status: row.status,
      errorText: row.error ?? null,
      actorUserId: row.actorUserId,
      createdAt: new Date(),
    })
    .run();
}

/** 只暴露对客字段：内部核算（成本/毛利/红线/审批）一律不进入接口。 */
export function publishedDocument(loaded: LoadedConfirmation): QuoteConfirmationDocument {
  return {
    quoteId: loaded.quoteId,
    quoteNo: loaded.quoteNo,
    title: loaded.title,
    customerName: loaded.customerName,
    status: loaded.status,
    statusLabel: loaded.statusLabel,
    ownerName: loaded.ownerName,
    issuedOn: loaded.issuedOn,
    generatedAt: loaded.generatedAt,
    replyDeadline: loaded.replyDeadline,
    replyDeadlineDays: loaded.replyDeadlineDays,
    customer: loaded.customer,
    vendor: loaded.vendor,
    summary: loaded.summary,
    items: loaded.items,
    itemsEdited: loaded.itemsEdited,
    savedAt: loaded.savedAt,
  };
}
