import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  BuilderItemsSchema,
  builderItemsToProjectConfig,
  computeBuilderQuote,
  type BuilderRole,
  type BuilderTaxConfig,
} from "@contracts/builder";
import { builderTaxConfigFromRules, PriceBookRulesSchema, QuotePricingError, type QuoteBreakdown, type PriceBookRules } from "@contracts/quote";
import { diffQuoteBreakdowns, QUOTE_DIFF_STATUS_LABELS, summarizeQuoteDiff } from "@contracts/quoteDiff";
import { WORK_BLOCKS, pertExpected } from "@contracts/workBlocks";
import type { SessionUser } from "../context";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { getSqliteClient } from "../queries/connection";
import { quoteScope } from "../repositories/accessScope";
import { assertQuoteReadable, assertQuoteContribution } from "./quoteAccess";
import { loadPermissionGrants } from "./permissionGrants";
import { hasDomainReadAll } from "./quoteAccessPolicy";
import { getCalibratedBoost } from "./quoteRetroService";
import { addQuoteMemoryNote } from "./quoteMemoryService";
import { AgentRateLimitError, consumeAgentSimulationBudget } from "./quoteAgentService";
import { createQuote, ensureDefaultPriceBook, getQuoteDetail, listPriceBooks } from "./quoteService";

export class AgentInputError extends Error {}

export function parseAgentItems(value: unknown) {
  const parsed = BuilderItemsSchema.safeParse(value);
  if (!parsed.success) {
    throw new AgentInputError(parsed.error.issues.map(issue => `${issue.path.join(".")}：${issue.message}`).join("；"));
  }
  return parsed.data;
}

type PriceBookRow = Awaited<ReturnType<typeof listPriceBooks>>[number];

async function activeRules(actor: SessionUser): Promise<{ book: PriceBookRow; rules: PriceBookRules }> {
  await ensureDefaultPriceBook(actor.id);
  const books = await listPriceBooks();
  const book = books.filter(entry => entry.status === "active").sort((left, right) =>
    (right.activatedAt?.getTime() ?? 0) - (left.activatedAt?.getTime() ?? 0) || right.id - left.id
  )[0];
  if (!book) throw new AgentInputError("公司价目表尚未配置，请联系管理员。");
  const rules = PriceBookRulesSchema.parse(book.rulesJson);
  return { book, rules };
}

export function taxConfigOf(rules: PriceBookRules): BuilderTaxConfig {
  return builderTaxConfigFromRules(rules);
}

export function rolesOf(rules: PriceBookRules): BuilderRole[] {
  return rules.laborRoles.map(role => ({
    id: role.key,
    name: role.name,
    pricePerDay: role.dailyRate,
  }));
}

const roundCents = (cents: number) => Math.round(cents);

/** 对外安全的基线：包含角色与税率，不含内部人天成本。 */
export async function getQuoteBaselines(actor: SessionUser) {
  const { book, rules } = await activeRules(actor);
  const boost = await getCalibratedBoost();
  return {
    price_book: { name: book.name, version: book.version, content_hash: book.contentHash, currency: book.currency },
    roles: rules.laborRoles.map(role => ({
      key: role.key,
      name: role.name,
      description: role.description ?? "",
      daily_rate: role.dailyRate,
      currency: "CNY",
    })),
    tax: {
      service_percent: rules.tax.rate * 100,
      hardware_percent: rules.projectSettings.hardwareTaxPercent,
      days_per_month: rules.projectSettings.daysPerMonth,
    },
    // 四税目与双红线（v4）：外部 Agent 需要知道每类税目的开票税率与红线口径。
    tax_categories: {
      service_6: { invoice_percent: rules.tax.rate * 100, margin_floor_percent: rules.projectSettings.marginFloorPercent },
      hardware_13: { invoice_percent: rules.projectSettings.hardwareTaxPercent, margin_floor_percent: rules.projectSettings.hardwareMarginFloorPercent },
      software_license_13: { invoice_percent: rules.projectSettings.softwareLicenseTaxPercent, rebate_percent: rules.projectSettings.softwareLicenseTaxPercent - rules.projectSettings.softwareEffectiveTaxPercent },
      tech_dev_0: { invoice_percent: 0, stamp_duty_percent: rules.projectSettings.stampDutyPercent },
    },
    margin_floor_percent: rules.projectSettings.marginFloorPercent,
    hardware_margin_floor_percent: rules.projectSettings.hardwareMarginFloorPercent,
    discount_policy: rules.discountPolicy,
    calibrated_boost: boost,
    work_blocks: WORK_BLOCKS.map(block => ({
      key: block.key,
      name: block.name,
      category: block.category,
      kind: block.kind,
      pert_days: pertExpected(block),
      optimistic: block.optimistic,
      most_likely: block.mostLikely,
      pessimistic: block.pessimistic,
      market_range: { min: block.marketMin, max: block.marketMax },
      pricing_mode: block.pricingMode,
      note: block.note,
    })),
  };
}

/** PATs receive public prices only. Actual cost/margin decisions remain behind the Web approval gate. */
export async function simulateQuoteMargin(actor: SessionUser, input: { items: unknown; discountPct?: number; budgetTotal?: number | null }) {
  const items = parseAgentItems(input.items);
  consumeAgentSimulationBudget(actor.id);
  const { rules } = await activeRules(actor);
  const taxConfig = taxConfigOf(rules);
  const roles = rolesOf(rules);
  const payable = typeof input.discountPct === "number" && Number.isFinite(input.discountPct) ? Math.max(0, Math.min(100, input.discountPct)) : 100;
  const summary = computeBuilderQuote(items, roles, payable, taxConfig);
  const budget = input.budgetTotal ?? null;
  return {
    currency: "CNY",
    payable_percent: payable,
    subtotal_cents: roundCents(summary.totals.listRevenueCents),
    net_revenue_cents: roundCents(summary.totals.revenueCents),
    tax_cents: roundCents(summary.totals.taxCents),
    total_cents: roundCents(summary.totals.totalCents),
    tax_breakdown: {
      service_percent: taxConfig.serviceTaxPct,
      hardware_percent: taxConfig.hardwareTaxPct,
      service_tax_cents: roundCents(summary.totals.serviceTaxCents),
      hardware_tax_cents: roundCents(summary.totals.hardwareTaxCents),
    },
    margin_status: "REVIEW_REQUIRED" as const,
    requires_web_margin_review: true,
    margin_floor_percent: taxConfig.marginFloorPct,
    budget_delta_cents: budget != null ? roundCents(summary.totals.totalCents - Math.round(budget * 100)) : null,
  };
}

/** 只创建 DRAFT；正式导出与放行仍必须在 Web 端由负责人操作。 */
export async function createQuoteDraft(actor: SessionUser, input: {
  meta: { title: string; customerName: string; project?: string };
  items: unknown;
  discountPct?: number;
  riskNotes?: string[];
  requestId?: string;
}) {
  const items = parseAgentItems(input.items);
  const { book, rules } = await activeRules(actor);
  const taxConfig = taxConfigOf(rules);
  const payable = typeof input.discountPct === "number" && Number.isFinite(input.discountPct) ? Math.max(0, Math.min(100, input.discountPct)) : 100;
  const config = builderItemsToProjectConfig(items, payable, taxConfig);
  const riskNote = (input.riskNotes ?? []).map(note => note.trim()).filter(Boolean).join("；").slice(0, 480);
  const created = await createQuote(actor, {
    title: input.meta.title.trim(),
    customerName: input.meta.customerName.trim(),
    config,
    priceBookId: book.id,
    changeNote: riskNote ? `Agent 风险提示：${riskNote}` : "由本地 Agent 创建",
    requestId: input.requestId,
  }, { meta: input.meta, items, discountPct: payable, riskNotes: input.riskNotes ?? [] });
  return {
    quote_id: created.quote.id,
    quote_no: created.quote.quoteNo,
    status: created.quote.status,
    total_cents: roundCents(created.quote.totalCents),
    preview_path: `/quotes/${created.quote.id}`,
    price_book_version: created.revision.priceBookVersion,
    risk_notes: input.riskNotes ?? [],
  };
}

export async function getQuoteDiff(actor: SessionUser, input: { quoteId: number; baseVer: number; targetVer: number }) {
  await assertQuoteReadable(actor, input.quoteId);
  const detail = await getQuoteDetail(input.quoteId);
  const revisions = detail.revisions;
  const base = revisions.find(revision => revision.revisionNo === input.baseVer);
  const target = revisions.find(revision => revision.revisionNo === input.targetVer);
  if (!base || !target) throw new AgentInputError(`找不到指定版本：v${input.baseVer} / v${input.targetVer}`);
  const baseBreakdown = base.breakdownJson as QuoteBreakdown;
  const targetBreakdown = target.breakdownJson as QuoteBreakdown;
  const rows = diffQuoteBreakdowns(baseBreakdown, targetBreakdown);
  const summary = summarizeQuoteDiff(baseBreakdown, targetBreakdown);
  return {
    quote_id: input.quoteId,
    quote_no: detail.quote.quoteNo,
    base_ver: input.baseVer,
    target_ver: input.targetVer,
    total_cents: summary.totalCents,
    total_delta_cents: summary.totalCents.deltaCents,
    rows: rows.map(row => ({
      key: row.key,
      status: row.status,
      status_label: QUOTE_DIFF_STATUS_LABELS[row.status],
      label: row.targetLabel ?? row.baseLabel ?? row.key,
      base_amount_cents: row.baseAmountCents ?? null,
      target_amount_cents: row.targetAmountCents ?? null,
      delta_cents: row.deltaCents,
    })),
    changed_rows: rows.filter(row => row.status !== "unchanged").length,
  };
}

type MemoryRow = {
  id: number;
  quoteId: number;
  kind: string;
  content: string;
  createdAt: number;
  creatorName: string;
  quoteNo: string;
  customerName: string;
  quoteTitle: string;
};

/** 团队共享记忆检索：只返回当前 token 对应账号可读的报价经验。 */
export async function searchQuoteMemory(
  actor: SessionUser,
  input: { query?: string; customer?: string; quoteId?: number; kind?: "feedback" | "outcome"; limit?: number },
) {
  const db = getSqliteClient();
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  const grants = await loadPermissionGrants(actor.id);
  const scope = quoteScope(
    actor,
    { readAll: hasDomainReadAll(grants) },
    { ownerUserId: sql`q.owner_user_id`, projectId: sql`q.project_id` },
  );
  if (scope) {
    const query = new SQLiteSyncDialect().sqlToQuery(scope);
    conditions.push(query.sql);
    params.push(...query.params as Array<string | number>);
  }
  if (input.quoteId !== undefined) { conditions.push("n.quote_id = ?"); params.push(input.quoteId); }
  if (input.kind) { conditions.push("n.kind = ?"); params.push(input.kind); }
  if (input.query) {
    conditions.push("n.content LIKE ? ESCAPE '\\'");
    params.push(`%${input.query.replace(/[\\%_]/g, "\\$&")}%`);
  }
  if (input.customer) {
    conditions.push("q.customer_name LIKE ? ESCAPE '\\'");
    params.push(`%${input.customer.replace(/[\\%_]/g, "\\$&")}%`);
  }
  if (!conditions.length) conditions.push("1 = 1");
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  params.push(limit);
  const rows = db
    .prepare(
      `SELECT n.id, n.quote_id AS quoteId, n.kind, n.content, n.created_at * 1000 AS createdAt,
        COALESCE(u.display_name, u.username) AS creatorName, q.quote_no AS quoteNo,
        q.customer_name AS customerName, q.title AS quoteTitle
       FROM quote_memory_notes n JOIN quotes q ON q.id = n.quote_id JOIN users u ON u.id = n.created_by
       WHERE ${conditions.join(" AND ")} ORDER BY n.id DESC LIMIT ?`
    )
    .all(...params) as MemoryRow[];
  return rows.map(row => ({
    id: row.id,
    quote_id: row.quoteId,
    quote_no: row.quoteNo,
    customer_name: row.customerName,
    quote_title: row.quoteTitle,
    kind: row.kind,
    content: row.content,
    creator: row.creatorName,
    created_at: new Date(row.createdAt).toISOString(),
  }));
}

export async function addQuoteMemory(actor: SessionUser, input: { quoteId: number; kind: "feedback" | "outcome"; content: string }) {
  const content = input.content.trim();
  if (!content || content.length > 4000) throw new AgentInputError("记忆内容需在 1–4000 字之间");
  await assertQuoteContribution(actor, input.quoteId);
  const result = await addQuoteMemoryNote(actor.id, { ...input, content });
  return { ...result, quote_id: input.quoteId, kind: input.kind, content };
}

export function agentErrorStatus(error: unknown): number {
  if (error instanceof AgentRateLimitError) return 429;
  if (error instanceof AgentInputError || error instanceof z.ZodError || error instanceof QuotePricingError || error instanceof RangeError) return 400;
  if (error instanceof TRPCError) {
    const codes: Partial<Record<TRPCError["code"], number>> = {
      BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404,
      CONFLICT: 409, PRECONDITION_FAILED: 412, TOO_MANY_REQUESTS: 429, SERVICE_UNAVAILABLE: 503,
    };
    return codes[error.code] ?? 500;
  }
  return 500;
}
