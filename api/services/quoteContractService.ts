/**
 * 报价 → 合同初稿服务：装载报价 → 派生金额/明细 → 生成/读取/编辑/状态流转。
 * 金额全部来自后端报价版本（breakdownJson），合同不参与计价、不改变任何金额。
 * 正文编辑守卫与确认单一致：命中内部核算语义直接拒绝。
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, like, or, sql } from "drizzle-orm";
import { quotes, users } from "@db/schema";
import { formatCentsInChinese } from "@contracts/money";
import { clientQuoteLines } from "@contracts/quoteExport";
import { QuotePresentationSchema, type QuoteBreakdown, type QuotePresentation } from "@contracts/quote";
import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TRANSITIONS,
  ContractContentSchema,
  type ContractContent,
  type ContractLine,
  type ContractListItem,
  type ContractStatus,
  type ListContractsInput,
  type ListContractsResult,
  type QuoteContractDocument,
} from "@contracts/quoteContract";
import { getDb, getSqliteClient } from "../queries/connection";
import { getQuoteDetail } from "./quoteService";
import { moneyText, docDate } from "./quoteConfirmationService";
import { containsInternalTerm } from "./quoteConfirmationRules";
import { loadCompanyProfile, loadContractTemplate } from "./quoteContractTemplate";
import { migrateQuoteContractSchema, quoteContracts } from "./quoteContractSchema";

export type ContractActor = { id: number; role: string; displayName?: string | null };

export function contractSchema(): void {
  migrateQuoteContractSchema(getSqliteClient());
}

type ContractRow = typeof quoteContracts.$inferSelect;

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
  const delivery = presentation.deliveryScope?.trim();
  const base = `甲方（${customerName}）拟就「${title}」项目向乙方采购软硬件一体交付服务，双方经协商一致，以双方确认的报价单为计价依据签订本合同。`;
  return delivery ? `${base}项目范围口径：${delivery}`.slice(0, 2000) : base.slice(0, 2000);
}

function parseContent(raw: unknown, fallback: () => ContractContent): ContractContent {
  const parsed = ContractContentSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallback();
}

/** 装载完整合同文档（金额/明细每次从报价当前版本实时派生；正文从合同快照读取）。 */
async function loadContractDocument(row: ContractRow, actor: ContractActor): Promise<QuoteContractDocument> {
  const detail = await getQuoteDetail(row.quoteId);
  const quote = detail.quote;
  const presentation = QuotePresentationSchema.parse((quote.presentationJson ?? {}) as Record<string, unknown>);
  const breakdown = (detail.currentRevision?.breakdownJson ?? null) as QuoteBreakdown | null;
  const mode = breakdown?.mode ?? breakdown?.config.mode ?? "product";
  const fallback: () => ContractContent = () => ({
    background: backgroundOf(row.title, presentation, row.customerName),
    template: loadContractTemplate(),
  });
  const ownerName = quote.ownerName || quote.ownerUsername || "-";
  const company = loadCompanyProfile();
  const locked = row.status === "signed" || row.status === "void";
  const editable = !locked && (actor.role === "admin" || quote.ownerUserId === actor.id);
  return {
    id: row.id,
    contractNo: row.contractNo,
    quoteId: row.quoteId,
    quoteNo: row.quoteNo,
    revisionNo: row.revisionNo,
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
    },
    vendor: {
      name: company.name,
      contactName: company.contactName,
      contactPhone: company.contactPhone,
      contactEmail: company.contactEmail,
    },
    modeLabel: mode === "project" ? "项目型交付" : "产品 / 服务",
    priceModeLabel: breakdown?.config.taxMode === "exclusive" ? "未税单价 + 增值税" : "含税",
    lines: breakdown ? contractLinesOf(breakdown) : [],
    amounts: amountsOf(breakdown),
    deliveryText: presentation.deliveryScope?.trim() || "以双方确认的交付物清单为准",
    content: parseContent(row.contentJson, fallback),
    editable,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function getRow(contractId: number): ContractRow {
  const row = getDb().select().from(quoteContracts).where(eq(quoteContracts.id, contractId)).limit(1).get();
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "合同不存在" });
  return row;
}

async function ownerUserIdOf(quoteId: number): Promise<number> {
  const detail = await getQuoteDetail(quoteId);
  return detail.quote.ownerUserId;
}

/** 从报价生成合同初稿：每次生成新记录（同一报价可多次生成新版本）。 */
export async function createContractFromQuote(
  actor: ContractActor,
  input: { quoteId: number },
): Promise<{ contractId: number; contractNo: string }> {
  contractSchema();
  const detail = await getQuoteDetail(input.quoteId);
  const quote = detail.quote;
  if (!detail.currentRevision) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "该报价还没有有效版本，不能生成合同" });
  }
  const presentation = QuotePresentationSchema.parse((quote.presentationJson ?? {}) as Record<string, unknown>);
  const contractNo = nextContractNo();
  const content: ContractContent = {
    background: backgroundOf(quote.title, presentation, quote.customerName),
    template: loadContractTemplate(),
  };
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
}

export async function getQuoteContract(actor: ContractActor, contractId: number): Promise<QuoteContractDocument> {
  contractSchema();
  const row = getRow(contractId);
  return loadContractDocument(row, actor);
}

/** 列表：金额/负责人从 quotes/users 关联派生，主表分页。 */
export async function listContracts(input: ListContractsInput): Promise<ListContractsResult> {
  contractSchema();
  const conditions = [];
  if (input.status) conditions.push(eq(quoteContracts.status, input.status));
  if (input.search) {
    const needle = `%${input.search.replace(/[%_]/g, "")}%`;
    conditions.push(
      or(
        like(quoteContracts.contractNo, needle),
        like(quoteContracts.customerName, needle),
        like(quoteContracts.quoteNo, needle),
        like(quoteContracts.title, needle),
      ),
    );
  }
  const cursorId = typeof input.cursor === "number" ? input.cursor : null;
  if (cursorId) conditions.push(sql`${quoteContracts.id} < ${cursorId}`);
  const rows = getDb()
    .select({
      row: quoteContracts,
      totalCents: quotes.totalCents,
      ownerName: users.displayName,
      ownerUsername: users.username,
    })
    .from(quoteContracts)
    .leftJoin(quotes, eq(quoteContracts.quoteId, quotes.id))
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

/** 保存合同正文（草稿/已定稿均可编辑；签署/作废后锁定）。 */
export async function saveContractDraft(actor: ContractActor, input: { contractId: number; content: ContractContent }) {
  contractSchema();
  const row = getRow(input.contractId);
  const ownerUserId = await ownerUserIdOf(row.quoteId);
  if (actor.role !== "admin" && ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以修改合同初稿" });
  }
  if (row.status === "signed" || row.status === "void") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `合同已${CONTRACT_STATUS_LABELS[row.status as ContractStatus]}，正文已锁定`,
    });
  }
  const parsed = ContractContentSchema.parse(input.content);
  for (const text of [parsed.background, ...Object.values(parsed.template)]) {
    const hit = containsInternalTerm(text);
    if (hit) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `合同正文不能包含内部核算信息（命中「${hit}」），请改为对客表述`,
      });
    }
  }
  getDb()
    .update(quoteContracts)
    .set({ contentJson: parsed, updatedBy: actor.id, updatedAt: new Date() })
    .where(eq(quoteContracts.id, input.contractId))
    .run();
  return { savedAt: new Date().toISOString() };
}

/** 状态流转（状态机守卫：draft→finalized/void；finalized→signed/draft/void；signed/void 终态）。 */
export async function changeContractStatus(
  actor: ContractActor,
  input: { contractId: number; status: ContractStatus; note?: string },
) {
  contractSchema();
  const row = getRow(input.contractId);
  const ownerUserId = await ownerUserIdOf(row.quoteId);
  if (actor.role !== "admin" && ownerUserId !== actor.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以变更合同状态" });
  }
  const allowed = CONTRACT_STATUS_TRANSITIONS[row.status as ContractStatus] ?? [];
  if (!allowed.includes(input.status)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `合同状态「${CONTRACT_STATUS_LABELS[row.status as ContractStatus]}」不能变更为「${CONTRACT_STATUS_LABELS[input.status]}」`,
    });
  }
  getDb()
    .update(quoteContracts)
    .set({
      status: input.status,
      statusNote: input.note?.trim() || null,
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .where(eq(quoteContracts.id, input.contractId))
    .run();
  return { status: input.status, changedAt: new Date().toISOString() };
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
