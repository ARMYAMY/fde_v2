import { createHash } from "node:crypto";
import { and, desc, eq, isNotNull, isNull, like, or, sql, type SQL } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";
import { migrateQuoteDeleteSchema } from "@db/quote-delete-schema";
import { migrateQuoteWrites } from "@db/quote-write-schema";
import { itemEffortDays } from "@contracts/builder";
import {
  auditLogs,
  customerGroups,
  customers,
  projects,
  quoteEvents,
  quotePriceBooks,
  quoteRevisions,
  quotes,
  users,
} from "@db/schema";
import { getDb, getSqliteClient, type AppTransaction } from "../queries/connection";
import { env } from "../lib/env";
import { enqueueMemoryJob } from "./openjiuwenMemoryJobs";
import { resolveOpenJiuwenDataLink } from "./openjiuwenConfig";
import { resolveCustomerGroupId } from "./customerLink";
import { loadQuoteAccess, quoteReadScopeFor } from "./quoteAccess";
import { projectScope } from "../repositories/accessScope";
import { ensurePermissionSchema } from "./permissionGrants";
import { assignQuoteApproval, mayDecideQuoteApproval, quoteApprovalInboxFilter, readQuoteApprovalAssignment, readQuoteApprovalPolicy } from "./quoteApprovalWorkflow";
import { buildQuoteAbility, canReadQuote } from "./quoteAccessPolicy";
import {
  bindQuoteConfigToPriceBook,
  builderTaxConfigFromRules,
  canDeleteQuoteStatus,
  canTransitionQuoteStatus,
  computeQuote,
  PriceBookRulesSchema,
  QuoteConfigSchema,
  validateQuoteBreakdown,
  defaultPriceBookName,
  defaultPriceBookRules,
  quoteFingerprintInput,
  QUOTE_DELETED_FILTER,
  QUOTE_STATUS_LABELS,
  type QuoteListStatusFilter,
  mergePriceBookCatalogSeeds,
  stableStringify,
  type PriceBookRules,
  type QuoteBreakdown,
  type QuoteConfig,
  type QuotePresentation,
  QuotePresentationSchema,
  type QuoteStatus,
} from "@contracts/quote";
import { TRPCError } from "@trpc/server";

export type QuoteActor = { id: number; role: string };

/** 会触发中台记忆沉淀的报价状态（与自建 KB 同步的关键状态一致）。 */
const MEMORY_QUOTE_STATUSES = new Set(["sent", "accepted", "rejected", "expired", "archived"]);

type PriceBookRow = typeof quotePriceBooks.$inferSelect;
type QuoteRow = typeof quotes.$inferSelect;
type RevisionRow = typeof quoteRevisions.$inferSelect;

export type QuoteApprovalGate = {
  requiresApproval: boolean;
  costUnknown: boolean;
  belowMarginFloor: boolean;
  reasons: Array<"amount" | "discount" | "low_margin" | "below_redline" | "cost_unknown">;
  approved: boolean;
  approvedBy: number | null;
  canExport: boolean;
};

type QuoteWriteResult = { quote: QuoteRow; revision: RevisionRow & { approvalGate: QuoteApprovalGate } };
const RequestIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_:-]+$/);

function ensureWriteSchema() {
  // Also safe after an enclosing transaction/savepoint has rolled back schema creation.
  migrateQuoteWrites(getSqliteClient());
  // 报价软删除列（deleted_at / deleted_by / deleted_from_status）同样按需补齐，
  // 所有读写入口都先经过这里，避免旧库缺列时 Drizzle 直接报错。
  migrateQuoteDeleteSchema(getSqliteClient());
}

function withQuoteWrite<T>(
  actor: QuoteActor,
  operation: "create" | "revise" | "duplicate",
  input: { requestId?: string },
  run: (tx: AppTransaction) => T,
  requestPayload?: unknown
): T {
  const parsed = RequestIdSchema.optional().safeParse(input.requestId);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "请求标识需为 1–128 个字母、数字、下划线、冒号或短横线" });
  const requestId = parsed.data;
  const payload = { ...input };
  delete payload.requestId;
  const requestHash = createHash("sha256").update(stableStringify(requestPayload ?? payload)).digest("hex");
  ensureWriteSchema();
  const sqlite = getSqliteClient();
  return getDb().transaction(tx => {
    if (requestId) {
      const saved = sqlite.prepare(
        "SELECT request_hash AS requestHash, result_json AS resultJson FROM quote_write_requests WHERE actor_user_id = ? AND operation = ? AND request_id = ?"
      ).get(actor.id, operation, requestId) as { requestHash: string; resultJson: string } | undefined;
      if (saved) {
        if (saved.requestHash !== requestHash) throw new TRPCError({ code: "CONFLICT", message: "该请求标识已用于不同内容，请刷新后重新提交" });
        return superjson.parse<T>(saved.resultJson);
      }
    }
    const result = run(tx);
    if (requestId) {
      sqlite.prepare(
        "INSERT INTO quote_write_requests (actor_user_id, operation, request_id, request_hash, result_json) VALUES (?, ?, ?, ?, ?)"
      ).run(actor.id, operation, requestId, requestHash, superjson.stringify(result));
    }
    return result;
  }, { behavior: "immediate" });
}

function assertExpectedRevision(quote: QuoteRow, expectedRevisionNo: number) {
  if (!Number.isSafeInteger(expectedRevisionNo) || expectedRevisionNo < 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "请提供当前报价修订号" });
  }
  if (quote.currentRevisionNo !== expectedRevisionNo) {
    throw new TRPCError({ code: "CONFLICT", message: "报价已被其他操作修订，请刷新后重新提交" });
  }
}

export type QuoteCustomerOption = { name: string; customerGroupId: number | null };

/** Merge customer groups and visit customers so the quote form never hides known customers. */
export async function listQuoteCustomerOptions(): Promise<QuoteCustomerOption[]> {
  const db = getDb();
  const [groups, visits] = await Promise.all([
    db.select({ id: customerGroups.id, name: customerGroups.name }).from(customerGroups),
    db.select({ name: customers.name, customerGroupId: customers.customerGroupId }).from(customers),
  ]);
  const normalize = (value: string) => value.trim().toLowerCase().replace(/[\s ]+/g, "");
  const options = new Map<string, QuoteCustomerOption>();
  for (const group of groups) {
    const key = normalize(group.name);
    if (key && !options.has(key)) options.set(key, { name: group.name.trim(), customerGroupId: group.id });
  }
  for (const visit of visits) {
    const key = normalize(visit.name);
    if (key && !options.has(key)) options.set(key, { name: visit.name.trim(), customerGroupId: visit.customerGroupId ?? null });
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export function hashPriceBookRules(rules: PriceBookRules): string {
  return createHash("sha256").update(stableStringify(rules)).digest("hex");
}

export function hashQuoteRevision(
  config: QuoteConfig,
  priceBookHash: string
): string {
  return createHash("sha256")
    .update(stableStringify(quoteFingerprintInput(config, priceBookHash)))
    .digest("hex");
}

export function formatYuan(cents: number): string {
  return `¥${(cents / 100).toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function findActivePriceBook(): PriceBookRow | undefined {
  return getDb()
    .select()
    .from(quotePriceBooks)
    .where(eq(quotePriceBooks.status, "active"))
    .orderBy(desc(quotePriceBooks.activatedAt), desc(quotePriceBooks.id))
    .limit(1)
    .get();
}

/** 首次使用时自动建立默认价目表，避免部署后还要手工塞种子数据。
 *
 * 同时承担四大类全口径价目表的幂等种子升级：当前生效版本缺少默认条目时，
 * 另建一个新版本并在原版本基础上只追加缺失 key（不覆盖管理员已维护的成本/报价/单位/税目），
 * 再把原版本转为历史版本。无新增时不写库，因此可以每次读取都安全调用。
 */
export async function ensureDefaultPriceBook(
  actorId: number
): Promise<PriceBookRow> {
  const rules = defaultPriceBookRules();
  const db = getDb();
  return db.transaction(tx => {
    const active = tx
      .select()
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.status, "active"))
      .orderBy(desc(quotePriceBooks.activatedAt), desc(quotePriceBooks.id))
      .limit(1)
      .get();
    if (active) {
      const parsed = PriceBookRulesSchema.safeParse(active.rulesJson);
      // 历史快照本身无效时不自动改写，交给管理员处理，避免猜错口径。
      if (!parsed.success) return active;
      const rawHasCatalog = Array.isArray((active.rulesJson as { catalogItems?: unknown } | null)?.catalogItems);
      const merged = mergePriceBookCatalogSeeds(parsed.data);
      const needsUpgrade = !rawHasCatalog || merged.addedLaborKeys.length > 0 || merged.addedCatalogKeys.length > 0;
      if (!needsUpgrade) return active;
      const nextVersion = (tx
        .select({ version: quotePriceBooks.version })
        .from(quotePriceBooks)
        .where(eq(quotePriceBooks.name, active.name))
        .orderBy(desc(quotePriceBooks.version))
        .limit(1)
        .get()?.version ?? active.version) + 1;
      const now = new Date();
      tx.update(quotePriceBooks)
        .set({ status: "retired", retiredAt: now })
        .where(eq(quotePriceBooks.id, active.id))
        .run();
      const row = tx
        .insert(quotePriceBooks)
        .values({
          name: active.name,
          version: nextVersion,
          status: "active",
          currency: active.currency,
          rulesJson: merged.rules,
          contentHash: hashPriceBookRules(merged.rules),
          note: `系统升级：补齐四大类全口径价目表种子（人力 ${merged.addedLaborKeys.length} 条 / 价目 ${merged.addedCatalogKeys.length} 条）`,
          createdBy: actorId,
          activatedAt: now,
        })
        .returning()
        .get();
      tx.insert(auditLogs)
        .values({
          actorUserId: actorId,
          entityType: "quote_price_book",
          entityId: row.id,
          action: "quote_price_book.catalog_seeded",
          beforeJson: { fromVersion: active.version, fromId: active.id },
          afterJson: { name: row.name, version: row.version, hash: row.contentHash, addedLaborKeys: merged.addedLaborKeys, addedCatalogKeys: merged.addedCatalogKeys },
          source: "system",
        })
        .run();
      return row;
    }
    const name = defaultPriceBookName();
    const latest = tx
      .select({ version: quotePriceBooks.version })
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.name, name))
      .orderBy(desc(quotePriceBooks.version))
      .limit(1)
      .get();
    const version = (latest?.version ?? 0) + 1;
    const row = tx
      .insert(quotePriceBooks)
      .values({
        name,
        version,
        status: "active",
        currency: "CNY",
        rulesJson: rules,
        contentHash: hashPriceBookRules(rules),
        note: "系统初始化：FDE 默认价目表",
        createdBy: actorId,
        activatedAt: new Date(),
      })
      .returning()
      .get();
    return row;
  });
}

function loadPriceBook(priceBookId?: number): PriceBookRow {
  if (priceBookId != null) {
    const row = getDb()
      .select()
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.id, priceBookId))
      .limit(1)
      .get();
    if (!row) {
      throw new TRPCError({ code: "NOT_FOUND", message: "价目表不存在" });
    }
    if (row.status !== "active") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "价目表已变更，请刷新后重新试算" });
    }
    return row;
  }
  return findActivePriceBook() ?? throwPriceBookMissing();
}

function throwPriceBookMissing(): never {
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: "尚未启用任何价目表，请管理员先保存并启用一版价目表",
  });
}

function priceAgainstBook(input: QuoteConfig, book: PriceBookRow) {
  const rules = PriceBookRulesSchema.safeParse(book.rulesJson);
  if (!rules.success) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "价目表配置无效，请管理员检查并重新启用" });
  try {
    const config = bindQuoteConfigToPriceBook(QuoteConfigSchema.parse(input), rules.data);
    const breakdown = validateQuoteBreakdown(computeQuote(config, rules.data, book.version));
    return { config, breakdown, rules: rules.data, contentHash: hashQuoteRevision(config, book.contentHash) };
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof RangeError) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "报价明细或计算结果超出有效范围，请检查条目、工作量与金额", cause: error });
    }
    throw error;
  }
}

function approvalGate(
  breakdown: QuoteBreakdown,
  rules: PriceBookRules | undefined,
  approvedBy: number | null = null,
  amountCents = readQuoteApprovalPolicy().amountCents,
  submittedForApproval = false
): QuoteApprovalGate {
  const config = QuoteConfigSchema.safeParse(breakdown.config);
  let costUnknown = false;
  if (breakdown.mode === "project") {
    costUnknown = !rules || !config.success || config.data.mode !== "project" || !breakdown.projectSummary;
    if (!costUnknown && rules && config.success && config.data.mode === "project") {
      const roles = new Map(rules.laborRoles.map(role => [role.key, role]));
      const project = config.data;
      costUnknown = project.mixedItems
        ? project.mixedItems.some(item => itemEffortDays(item, builderTaxConfigFromRules(rules)) > 0 && roles.get(item.roleId)?.costDailyRate == null)
        : project.phases.some(phase => phase.lines.some(line => line.days > 0 && roles.get(line.roleKey)?.costDailyRate == null));
    }
  }
  // 折扣原因只看折扣标志；毛利红线一票否决单独成因，优先级高于折扣。
  const discount = breakdown.flags.requiresApprovalFromDiscount
    || (breakdown.flags.requiresApproval && !breakdown.flags.belowRedline && breakdown.projectSummary?.belowMarginFloor !== true);
  const belowRedline = breakdown.flags.belowRedline === true;
  const belowMarginFloor = belowRedline || breakdown.projectSummary?.belowMarginFloor === true;
  const reasons: QuoteApprovalGate["reasons"] = [];
  if (belowRedline) reasons.push("below_redline");
  else if (belowMarginFloor) reasons.push("low_margin");
  if (discount) reasons.push("discount");
  if (amountCents !== null && breakdown.totals.totalCents >= amountCents) reasons.push("amount");
  if (costUnknown) reasons.push("cost_unknown");
  const requiresApproval = reasons.length > 0 || submittedForApproval;
  return {
    requiresApproval, costUnknown, belowMarginFloor, reasons,
    approved: approvedBy !== null, approvedBy,
    canExport: !costUnknown && (!requiresApproval || approvedBy !== null),
  };
}

function amountThresholdFor(status: string | undefined, amountCents = readQuoteApprovalPolicy().amountCents) {
  return status === "sent" || status === "accepted" || status === "rejected" || status === "expired"
    ? null : amountCents;
}

function revisionGate(revision: RevisionRow, status?: string): QuoteApprovalGate {
  const book = getDb().select().from(quotePriceBooks).where(eq(quotePriceBooks.id, revision.priceBookId)).get();
  const parsed = PriceBookRulesSchema.safeParse(book?.rulesJson);
  const approval = getSqliteClient().prepare(
    "SELECT approved_by AS approvedBy FROM quote_revision_approvals WHERE quote_id = ? AND revision_no = ? AND revision_hash = ?"
  ).get(revision.quoteId, revision.revisionNo, revision.contentHash) as { approvedBy: number } | undefined;
  const quote = status === undefined
    ? getDb().select({ status: quotes.status, revision: quotes.currentRevisionNo }).from(quotes).where(eq(quotes.id, revision.quoteId)).get()
    : undefined;
  const currentStatus = status ?? (quote?.revision === revision.revisionNo ? quote?.status : undefined);
  return approvalGate(revision.breakdownJson, parsed.success ? parsed.data : undefined, approval?.approvedBy ?? null,
    amountThresholdFor(currentStatus), currentStatus === "pending_approval");
}

/** One pair of reads per quote, rather than two queries per historical revision. */
function detailRevisionGates(quoteId: number, revisions: RevisionRow[], current: { status: string; currentRevisionNo: number }) {
  if (!revisions.length) return [];
  const books = getDb().select({ id: quotePriceBooks.id, rules: quotePriceBooks.rulesJson })
    .from(quotePriceBooks)
    .where(revisions.length === 1 ? eq(quotePriceBooks.id, revisions[0].priceBookId) : sql`${quotePriceBooks.id} IN (SELECT price_book_id FROM quote_revisions WHERE quote_id = ${quoteId})`).all();
  const rules = new Map(books.map(book => {
    const parsed = PriceBookRulesSchema.safeParse(book.rules);
    return [book.id, parsed.success ? parsed.data : undefined] as const;
  }));
  const approvals = getSqliteClient().prepare(
    "SELECT revision_no AS revisionNo, revision_hash AS hash, approved_by AS approvedBy FROM quote_revision_approvals WHERE quote_id = ?"
  ).all(quoteId) as Array<{ revisionNo: number; hash: string; approvedBy: number }>;
  const approved = new Map(approvals.map(row => [row.revisionNo, row]));
  const amountCents = readQuoteApprovalPolicy().amountCents;
  const currentAmountCents = amountThresholdFor(current.status, amountCents);
  return revisions.map(revision => {
    const approval = approved.get(revision.revisionNo);
    const isCurrent = revision.revisionNo === current.currentRevisionNo;
    return { ...revision, approvalGate: approvalGate(revision.breakdownJson, rules.get(revision.priceBookId), approval?.hash === revision.contentHash ? approval.approvedBy : null, isCurrent ? currentAmountCents : amountCents, isCurrent && current.status === "pending_approval") };
  });
}

export function previewQuote(input: {
  config: QuoteConfig;
  priceBookId?: number;
}) {
  const book = loadPriceBook(input.priceBookId);
  const priced = priceAgainstBook(input.config, book);
  return {
    priceBookId: book.id,
    priceBookName: book.name,
    priceBookVersion: book.version,
    priceBookHash: book.contentHash,
    pricingVersion: priced.breakdown.pricingVersion,
    contentHash: priced.contentHash,
    breakdown: priced.breakdown,
    approvalGate: approvalGate(priced.breakdown, priced.rules),
  };
}

// 报价编号前缀：2026-11-16 起改为 SZKT-（历史 QT- 单号不追溯）；日切沿用服务器本地时区。
const QUOTE_NO_PREFIX = "SZKT-";

function quoteNoPrefix(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${QUOTE_NO_PREFIX}${y}${m}${d}-`;
}

function nextQuoteNo(tx: AppTransaction): string {
  const prefix = quoteNoPrefix();
  // 当日流水取 id 最大的一条 +1；写入事务 + quoteNo 唯一索引双重防重号。
  const latest = tx
    .select({ quoteNo: quotes.quoteNo })
    .from(quotes)
    .where(like(quotes.quoteNo, `${prefix}%`))
    .orderBy(desc(quotes.id))
    .limit(1)
    .get();
  const sequence = latest
    ? Number.parseInt(latest.quoteNo.slice(prefix.length), 10) + 1
    : 1;
  return `${prefix}${String(Number.isFinite(sequence) && sequence > 0 ? sequence : 1).padStart(
    4,
    "0"
  )}`;
}

function writeEvent(
  tx: AppTransaction,
  input: {
    quoteId: number;
    revisionNo?: number | null;
    eventType: string;
    summary: string;
    metadata?: Record<string, unknown>;
    actorUserId: number;
  }
) {
  tx.insert(quoteEvents)
    .values({
      quoteId: input.quoteId,
      revisionNo: input.revisionNo ?? null,
      eventType: input.eventType,
      summary: input.summary,
      metadataJson: input.metadata ?? null,
      actorUserId: input.actorUserId,
    })
    .run();
}

function writeAudit(
  tx: AppTransaction,
  input: {
    actorUserId: number;
    entityId: number;
    action: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  }
) {
  tx.insert(auditLogs)
    .values({
      actorUserId: input.actorUserId,
      entityType: "quote",
      entityId: input.entityId,
      action: input.action,
      beforeJson: input.before ?? null,
      afterJson: input.after ?? null,
      source: "human",
    })
    .run();
}

function revisionPayload(input: {
  config: QuoteConfig;
  breakdown: QuoteBreakdown;
  book: PriceBookRow;
  contentHash: string;
  changeNote?: string | null;
  actorId: number;
}) {
  return {
    inputJson: input.config,
    breakdownJson: input.breakdown,
    priceBookId: input.book.id,
    priceBookVersion: input.book.version,
    priceBookHash: input.book.contentHash,
    pricingVersion: input.breakdown.pricingVersion,
    subtotalCents: input.breakdown.totals.subtotalCents,
    discountCents: input.breakdown.totals.discountCents,
    taxCents: input.breakdown.totals.taxCents,
    totalCents: input.breakdown.totals.totalCents,
    contentHash: input.contentHash,
    changeNote: input.changeNote ?? null,
    createdBy: input.actorId,
  };
}

function assertCanEdit(actor: QuoteActor, quote: QuoteRow) {
  if (actor.role !== "admin" && quote.ownerUserId !== actor.id) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有报价负责人或管理员可以修改该报价",
    });
  }
}

/** 已删除（回收站）的报价不能再修订、改抬头、换状态或导出；必须先恢复。 */
function assertNotDeleted(quote: QuoteRow) {
  if (quote.deletedAt) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "该报价已删除（可恢复），请先在报价列表的「已删除」中恢复后再操作",
    });
  }
}

function assertEditable(quote: QuoteRow) {
  if (quote.status === "accepted" || quote.status === "archived") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `报价状态为「${QUOTE_STATUS_LABELS[quote.status as QuoteStatus] ?? quote.status}」，不能继续修订`,
    });
  }
}

type QuoteCreateInput = {
  title: string;
  customerName: string;
  customerGroupId?: number | null;
  projectId?: number | null;
  config: QuoteConfig;
  priceBookId?: number;
  changeNote?: string;
  requestId?: string;
};

function createQuoteRows(actor: QuoteActor, input: QuoteCreateInput): QuoteWriteResult {
  const book = loadPriceBook(input.priceBookId);
  const db = getDb();
  // 客户主档自动回填：未显式指定分组时按客户名模糊匹配系统既有客户（公司）主档。
  const resolvedCustomerGroupId = resolveCustomerGroupId(input.customerName, input.customerGroupId);
  if (input.customerGroupId != null) {
    const customer = db
      .select({ id: customerGroups.id })
      .from(customerGroups)
      .where(eq(customerGroups.id, input.customerGroupId))
      .limit(1)
      .get();
    if (!customer) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "客户不存在，请重新选择" });
    }
  }
  if (input.projectId != null) {
    const project = db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, input.projectId), projectScope(actor) ?? sql`1 = 1`))
      .limit(1)
      .get();
    // 不区分“不存在”和“无权限”，避免成为项目存在性探针。
    if (!project) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "项目不存在或无权访问，请重新选择" });
    }
  }
  const { config, breakdown, contentHash, rules } = priceAgainstBook(input.config, book);
  const result = db.transaction(tx => {
    const quoteNo = nextQuoteNo(tx);
    const quote = tx
      .insert(quotes)
      .values({
        quoteNo,
        title: input.title,
        customerName: input.customerName,
        customerGroupId: resolvedCustomerGroupId,
        projectId: input.projectId ?? null,
        ownerUserId: actor.id,
        status: "draft",
        currency: "CNY",
        currentRevisionNo: 0,
        totalCents: breakdown.totals.totalCents,
        createdBy: actor.id,
        updatedAt: new Date(),
      })
      .returning()
      .get();
    const revision = tx
      .insert(quoteRevisions)
      .values({
        quoteId: quote.id,
        revisionNo: 0,
        ...revisionPayload({
          config,
          breakdown,
          book,
          contentHash,
          changeNote: input.changeNote,
          actorId: actor.id,
        }),
      })
      .returning()
      .get();
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: 0,
      eventType: "created",
      summary: `创建报价 v0：${formatYuan(breakdown.totals.totalCents)}（价目表 v${book.version}）`,
      metadata: {
        quoteNo,
        priceBookId: book.id,
        priceBookVersion: book.version,
        contentHash,
        totalCents: breakdown.totals.totalCents,
        requiresApproval: breakdown.flags.requiresApproval,
        config,
      },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id,
      entityId: quote.id,
      action: "quote.created",
      after: {
        quoteNo,
        revisionNo: 0,
        totalCents: breakdown.totals.totalCents,
        priceBookVersion: book.version,
      },
    });
    return { quote, revision: { ...revision, approvalGate: approvalGate(breakdown, rules) } };
  }, { behavior: "immediate" });
  return result;
}

/** requestPayload is the original internal Agent request, before deriving its active-book config. */
export async function createQuote(actor: QuoteActor, input: QuoteCreateInput, requestPayload?: unknown): Promise<QuoteWriteResult> {
  return withQuoteWrite(actor, "create", input, () => createQuoteRows(actor, input), requestPayload);
}

export async function reviseQuote(
  actor: QuoteActor,
  input: {
    quoteId: number;
    expectedRevisionNo: number;
    config: QuoteConfig;
    priceBookId?: number;
    changeNote?: string;
    requestId?: string;
  }
): Promise<QuoteWriteResult> {
  const result = withQuoteWrite(actor, "revise", input, tx => {
    const quote = tx
      .select()
      .from(quotes)
      .where(eq(quotes.id, input.quoteId))
      .limit(1)
      .get();
    if (!quote) {
      throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    }
    assertCanEdit(actor, quote);
    assertNotDeleted(quote);
    assertExpectedRevision(quote, input.expectedRevisionNo);
    assertEditable(quote);
    const current = tx
      .select()
      .from(quoteRevisions)
      .where(
        and(
          eq(quoteRevisions.quoteId, quote.id),
          eq(quoteRevisions.revisionNo, quote.currentRevisionNo)
        )
      )
      .limit(1)
      .get();
    if (!current) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "当前报价缺少可用修订版本，请先刷新后重试",
      });
    }
    const book = loadPriceBook(input.priceBookId);
    const { config, breakdown, contentHash, rules } = priceAgainstBook(input.config, book);
    const revisionNo = quote.currentRevisionNo + 1;
    const revision = tx
      .insert(quoteRevisions)
      .values({
        quoteId: quote.id,
        revisionNo,
        ...revisionPayload({
          config,
          breakdown,
          book,
          contentHash,
          changeNote: input.changeNote,
          actorId: actor.id,
        }),
      })
      .returning()
      .get();
    const previousStatus = quote.status;
    // Any revision is a new proposal and must pass the sending/approval flow again.
    const nextStatus = "draft";
    const updatedQuote = tx.update(quotes)
      .set({
        currentRevisionNo: revisionNo,
        totalCents: breakdown.totals.totalCents,
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(and(eq(quotes.id, quote.id), eq(quotes.currentRevisionNo, input.expectedRevisionNo)))
      .returning()
      .get();
    if (!updatedQuote) throw new TRPCError({ code: "CONFLICT", message: "报价已被其他操作修订，请刷新后重新提交" });
    const delta = breakdown.totals.totalCents - current.totalCents;
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo,
      eventType: "revised",
      summary: `修订为 v${revisionNo}：${formatYuan(breakdown.totals.totalCents)}（较 v${quote.currentRevisionNo} ${
        delta > 0 ? "+" : ""
      }${(delta / 100).toFixed(2)} 元）`,
      metadata: {
        fromRevision: quote.currentRevisionNo,
        toRevision: revisionNo,
        previousStatus,
        nextStatus,
        changeNote: input.changeNote ?? null,
        totalCents: breakdown.totals.totalCents,
        deltaCents: delta,
        contentHash,
        priceBookId: book.id,
        priceBookVersion: book.version,
        repriced: book.version !== current.priceBookVersion,
        config,
        requiresApproval: breakdown.flags.requiresApproval,
      },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id,
      entityId: quote.id,
      action: "quote.revised",
      before: { revisionNo: quote.currentRevisionNo, totalCents: current.totalCents },
      after: { revisionNo, totalCents: breakdown.totals.totalCents, status: nextStatus },
    });
    return {
      quote: updatedQuote,
      revision: { ...revision, approvalGate: approvalGate(breakdown, rules) },
    };
  });
  return result;
}

export async function changeQuoteStatus(
  actor: QuoteActor,
  input: { quoteId: number; expectedRevisionNo: number; status: QuoteStatus; note?: string; returnApproval?: boolean }
) {
  ensureWriteSchema();
  const db = getDb();
  ensurePermissionSchema();
  const result = db.transaction(tx => {
    const quote = tx.select().from(quotes).where(eq(quotes.id, input.quoteId)).get();
    if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    const approvalStep = quote.status === "pending_approval" && (input.status === "approved" || (input.status === "draft" && input.returnApproval));
    if (input.returnApproval && !approvalStep) throw new TRPCError({ code: "CONFLICT", message: "这份报价已不在待审批状态，请刷新" });
    const assignment = quote.status === "pending_approval" ? readQuoteApprovalAssignment(quote.id, quote.currentRevisionNo) : null;
    if (approvalStep) {
      if (!mayDecideQuoteApproval(actor.id, quote.ownerUserId, assignment)) throw new TRPCError({ code: "FORBIDDEN", message: "当前报价须由指派的审批人处理" });
      if (input.returnApproval && !input.note?.trim()) throw new TRPCError({ code: "BAD_REQUEST", message: "请填写退回原因" });
    } else assertCanEdit(actor, quote);
    assertNotDeleted(quote);
    assertExpectedRevision(quote, input.expectedRevisionNo);
    const from = quote.status as QuoteStatus;
    if (!canTransitionQuoteStatus(from, input.status)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `报价不能从「${QUOTE_STATUS_LABELS[from]}」变为「${QUOTE_STATUS_LABELS[input.status]}」`,
      });
    }
    const current = tx.select().from(quoteRevisions)
      .where(and(eq(quoteRevisions.quoteId, quote.id), eq(quoteRevisions.revisionNo, quote.currentRevisionNo))).get();
    if (!current) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前报价缺少修订版本，请刷新后重试" });
    const gate = revisionGate(current, from);
    const approved = input.status === "approved";
    const assignee = input.status === "pending_approval" ? assignQuoteApproval(quote.id, current.revisionNo, quote.ownerUserId, actor.id) : null;
    if (approved || input.status === "sent") {
      if (gate.costUnknown) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "内部成本未配置完整，无法确认毛利；请补全价目表成本后创建新修订" });
      if (!approved && (gate.requiresApproval || from === "approved") && !gate.approved) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该修订须先提交并获批，再记录发送" });
    }
    const update = tx.update(quotes)
      .set({ status: input.status, updatedAt: new Date() })
      .where(and(eq(quotes.id, quote.id), eq(quotes.currentRevisionNo, input.expectedRevisionNo), eq(quotes.status, from)))
      .run();
    if (update.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "报价状态已变化，请刷新后重试" });
    if (approved) {
      getSqliteClient().prepare(
        `INSERT INTO quote_revision_approvals (quote_id, revision_no, revision_hash, approved_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(quote_id, revision_no) DO UPDATE SET revision_hash = excluded.revision_hash, approved_by = excluded.approved_by, approved_at = unixepoch()`
      ).run(quote.id, current.revisionNo, current.contentHash, actor.id);
    }
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: quote.currentRevisionNo,
      eventType: "status_changed",
      summary: `状态：${QUOTE_STATUS_LABELS[from]} → ${QUOTE_STATUS_LABELS[input.status]}${input.returnApproval ? "（审批退回）" : ""}`,
      metadata: {
        from, to: input.status, note: input.note ?? null,
        requiresApproval: gate.requiresApproval, approvalReasons: gate.reasons,
        approvedByAdmin: approved ? actor.id : gate.approvedBy,
        assignedTo: assignee?.id ?? assignment?.assigneeId ?? null,
        contentHash: current.contentHash, totalCents: current.totalCents,
      },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id, entityId: quote.id, action: "quote.status_changed",
      before: { status: from, revisionNo: current.revisionNo },
      after: { status: input.status, revisionNo: current.revisionNo, contentHash: current.contentHash, requiresApproval: gate.requiresApproval, approvalReasons: gate.reasons, approved },
    });
    return { quoteId: quote.id, status: input.status, approvalGate: revisionGate(current, input.status) };
  }, { behavior: "immediate" });
  // 报价状态确认后异步沉淀到中台记忆库；失败不影响业务事务。
  const memoryLink = resolveOpenJiuwenDataLink();
  if (env.featureOpenjiuwenMemoryAuto && memoryLink.memoryAgentShortCode && memoryLink.memoryRepositoryId && MEMORY_QUOTE_STATUSES.has(result.status)) {
    try {
      enqueueMemoryJob({ sourceType: "quote", quoteId: input.quoteId, revisionNo: input.expectedRevisionNo, status: result.status });
    } catch (error) {
      console.warn("oj_memory_enqueue_failed", error instanceof Error ? error.message : "");
    }
  }
  return result;
}

export type QuoteDeleteResult = {
  quoteId: number;
  quoteNo: string;
  status: QuoteStatus;
  deletedAt: Date;
};

/**
 * 软删除（回收站）：只打标记，物理行与修订、事件、审计全部保留。
 * 服务端强校验状态，前端隐藏按钮只是体验，不是权限边界。
 */
export async function deleteQuote(
  actor: QuoteActor,
  input: { quoteId: number; note?: string }
): Promise<QuoteDeleteResult> {
  ensureWriteSchema();
  const db = getDb();
  return db.transaction(tx => {
    const quote = tx.select().from(quotes).where(eq(quotes.id, input.quoteId)).get();
    if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    if (quote.deletedAt) {
      throw new TRPCError({ code: "CONFLICT", message: "该报价已在「已删除」中，无需重复删除" });
    }
    assertCanEdit(actor, quote);
    const status = quote.status as QuoteStatus;
    if (!canDeleteQuoteStatus(status)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `当前状态为「${QUOTE_STATUS_LABELS[status] ?? status}」，只有草稿（测算中）报价可以删除；已提交审批或已生效的报价请使用归档`,
      });
    }
    const deletedAt = new Date();
    const update = tx.update(quotes)
      .set({ deletedAt, deletedBy: actor.id, deletedFromStatus: status, updatedAt: deletedAt })
      .where(and(eq(quotes.id, quote.id), isNull(quotes.deletedAt)))
      .run();
    if (update.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "报价已被其他操作修改，请刷新后重试" });
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: quote.currentRevisionNo,
      eventType: "deleted",
      summary: `删除报价（原状态：${QUOTE_STATUS_LABELS[status] ?? status}），可从「已删除」恢复`,
      metadata: { deletedFromStatus: status, note: input.note ?? null },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id,
      entityId: quote.id,
      action: "quote.deleted",
      before: { status, deletedAt: null, currentRevisionNo: quote.currentRevisionNo },
      after: { status, deletedAt: deletedAt.toISOString(), deletedFromStatus: status, note: input.note ?? null },
    });
    return { quoteId: quote.id, quoteNo: quote.quoteNo, status, deletedAt };
  }, { behavior: "immediate" });
}

/** 从回收站恢复：清掉删除标记，并把业务状态还原成删除前那一刻的值。 */
export async function restoreQuote(
  actor: QuoteActor,
  input: { quoteId: number }
): Promise<{ quoteId: number; quoteNo: string; status: QuoteStatus }> {
  ensureWriteSchema();
  const db = getDb();
  return db.transaction(tx => {
    const quote = tx.select().from(quotes).where(eq(quotes.id, input.quoteId)).get();
    if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    if (!quote.deletedAt) throw new TRPCError({ code: "CONFLICT", message: "该报价不在「已删除」中，无需恢复" });
    assertCanEdit(actor, quote);
    const restoredStatus = ((quote.deletedFromStatus as QuoteStatus | null) ?? quote.status) as QuoteStatus;
    const update = tx.update(quotes)
      .set({ deletedAt: null, deletedBy: null, deletedFromStatus: null, status: restoredStatus, updatedAt: new Date() })
      .where(and(eq(quotes.id, quote.id), isNotNull(quotes.deletedAt)))
      .run();
    if (update.changes !== 1) throw new TRPCError({ code: "CONFLICT", message: "报价已被其他操作修改，请刷新后重试" });
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: quote.currentRevisionNo,
      eventType: "restored",
      summary: `从「已删除」恢复（状态还原为：${QUOTE_STATUS_LABELS[restoredStatus] ?? restoredStatus}）`,
      metadata: { restoredStatus, deletedAt: quote.deletedAt?.toISOString() ?? null },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id,
      entityId: quote.id,
      action: "quote.restored",
      before: { deletedAt: quote.deletedAt.toISOString(), deletedFromStatus: quote.deletedFromStatus, status: quote.status },
      after: { deletedAt: null, status: restoredStatus },
    });
    return { quoteId: quote.id, quoteNo: quote.quoteNo, status: restoredStatus };
  }, { behavior: "immediate" });
}

/** 「已删除」筛选的数量徽标：与列表同一口径（只数当前账号可见的软删除记录）。 */
export async function countDeletedQuotes(actor: QuoteActor): Promise<number> {
  ensureWriteSchema();
  const scope = await quoteReadScopeFor(actor);
  const where = and(isNotNull(quotes.deletedAt), ...(scope ? [scope] : []));
  const [{ count }] = await getDb()
    .select({ count: sql<number>`count(*)` })
    .from(quotes)
    .where(where);
  return Number(count ?? 0);
}

export async function recordQuoteExport(
  actor: QuoteActor,
  input: { quoteId: number; revisionNo?: number; note?: string }
) {
  ensureWriteSchema();
  const db = getDb();
  return db.transaction(tx => {
    const quote = tx
      .select()
      .from(quotes)
      .where(eq(quotes.id, input.quoteId))
      .limit(1)
      .get();
    if (!quote) {
      throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    }
    assertCanEdit(actor, quote);
    assertNotDeleted(quote);
    const revisionNo = input.revisionNo ?? quote.currentRevisionNo;
    const revision = tx
      .select()
      .from(quoteRevisions)
      .where(
        and(
          eq(quoteRevisions.quoteId, quote.id),
          eq(quoteRevisions.revisionNo, revisionNo)
        )
      )
      .limit(1)
      .get();
    if (!revision) {
      throw new TRPCError({ code: "NOT_FOUND", message: "该修订版本不存在" });
    }
    const gate = revisionGate(revision);
    if (!gate.canExport) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: gate.costUnknown ? "该修订内部成本不完整，不能正式导出；请补全成本后创建新修订" : "该修订尚未获管理员批准，不能正式导出",
      });
    }
    const totalCents = revision.totalCents;
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo,
      eventType: "exported",
      summary: `导出报价单 v${revisionNo}（${formatYuan(totalCents)}）`,
      metadata: {
        revisionNo, totalCents, note: input.note ?? null,
        contentHash: revision.contentHash, approvedByAdmin: gate.approvedBy,
      },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id,
      entityId: quote.id,
      action: "quote.exported",
      after: { revisionNo, totalCents, contentHash: revision.contentHash, approvedByAdmin: gate.approvedBy, note: input.note ?? null },
    });
    return { ok: true, revisionNo, totalCents };
  });
}

export async function savePriceBook(
  actor: QuoteActor,
  input: { name?: string; rules: PriceBookRules; note?: string }
) {
  const name = input.name?.trim() || defaultPriceBookName();
  const rules = input.rules;
  const db = getDb();
  return db.transaction(tx => {
    const latest = tx
      .select({ version: quotePriceBooks.version })
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.name, name))
      .orderBy(desc(quotePriceBooks.version))
      .limit(1)
      .get();
    const version = (latest?.version ?? 0) + 1;
    const row = tx
      .insert(quotePriceBooks)
      .values({
        name,
        version,
        status: "draft",
        currency: "CNY",
        rulesJson: rules,
        contentHash: hashPriceBookRules(rules),
        note: input.note ?? null,
        createdBy: actor.id,
      })
      .returning()
      .get();
    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "quote_price_book",
        entityId: row.id,
        action: "quote_price_book.saved",
        afterJson: { name, version, hash: row.contentHash },
        source: "human",
      })
      .run();
    return row;
  });
}

export async function activatePriceBook(
  actor: QuoteActor,
  priceBookId: number
) {
  const db = getDb();
  return db.transaction(tx => {
    const target = tx
      .select()
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.id, priceBookId))
      .limit(1)
      .get();
    if (!target) {
      throw new TRPCError({ code: "NOT_FOUND", message: "价目表不存在" });
    }
    const active = tx
      .select()
      .from(quotePriceBooks)
      .where(eq(quotePriceBooks.status, "active"))
      .all();
    for (const row of active) {
      tx.update(quotePriceBooks)
        .set({ status: "retired", retiredAt: new Date() })
        .where(eq(quotePriceBooks.id, row.id))
        .run();
    }
    tx.update(quotePriceBooks)
      .set({ status: "active", activatedAt: new Date(), retiredAt: null })
      .where(eq(quotePriceBooks.id, target.id))
      .run();
    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "quote_price_book",
        entityId: target.id,
        action: "quote_price_book.activated",
        beforeJson: { activeIds: active.map(row => row.id) },
        afterJson: { activeId: target.id, name: target.name, version: target.version },
        source: "human",
      })
      .run();
    return { id: target.id, name: target.name, version: target.version };
  });
}

export type QuoteListInput = {
  page?: number;
  pageSize?: number;
  /** "deleted" 不是业务状态，而是回收站筛选：只返回已软删除的报价。 */
  status?: QuoteListStatusFilter;
  myApproval?: boolean;
  search?: string;
  mode?: "product" | "project";
  sort?: "updated" | "amount";
};

const QUOTE_PAGE_SIZE_MAX = 50;

function normalizePage(input: { page?: number; pageSize?: number }) {
  // page 从 1 起且非安全整数时归一为 1；pageSize 缺省 20，上限 50（与前端 10/20/50 档位一致）。
  const pageSize = input.pageSize ?? 20;
  const page = Number.isSafeInteger(input.page) && (input.page as number) >= 1 ? (input.page as number) : 1;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > QUOTE_PAGE_SIZE_MAX) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `每页数量需为 1–${QUOTE_PAGE_SIZE_MAX}` });
  }
  return { page, pageSize };
}

export async function listQuotes(actor: QuoteActor, input: QuoteListInput) {
  ensureWriteSchema();
  const db = getDb();
  const scope = await quoteReadScopeFor(actor);
  const approvalInbox = quoteApprovalInboxFilter(actor.id);
  const sort = input.sort ?? "updated";
  const { page: requestedPage, pageSize } = normalizePage(input);
  // 分页方式：LIMIT/OFFSET + 一次 COUNT 查询；排序值与 id 共同保证页内顺序稳定；updatedAt 需 coalesce 成数值列参与比较。
  const amountValue: SQL<number> = sql`${quotes.totalCents}`;
  const updatedValue: SQL<number> = sql`coalesce(${quotes.updatedAt}, 0)`;
  const sortValue: SQL<number> = sort === "amount" ? amountValue : updatedValue;
  const filters: SQL[] = [];
  if (scope) filters.push(scope);
  // 默认口径：删除 = 归档到回收站，所有列表与计数查询都不再返回它；
  // 只有显式筛选「已删除」时才反转这个条件（回收站视图）。
  const deletedView = input.status === QUOTE_DELETED_FILTER;
  filters.push(deletedView ? isNotNull(quotes.deletedAt) : isNull(quotes.deletedAt));
  if (input.status && !deletedView) filters.push(eq(quotes.status, input.status));
  if (input.myApproval) filters.push(approvalInbox);
  const revisionMode = sql<string | null>`(SELECT json_extract(input_json, '$.mode') FROM quote_revisions WHERE quote_id = ${quotes.id} AND revision_no = ${quotes.currentRevisionNo})`;
  if (input.mode) filters.push(input.mode === "product" ? sql`coalesce(${revisionMode}, 'product') = 'product'` : sql`${revisionMode} = 'project'`);
  if (input.search) {
    const term = `%${input.search.replace(/[\\%_]/g, "\\$&")}%`;
    filters.push(or(
      sql`${quotes.quoteNo} LIKE ${term} ESCAPE '\\'`,
      sql`${quotes.title} LIKE ${term} ESCAPE '\\'`,
      sql`${quotes.customerName} LIKE ${term} ESCAPE '\\'`
    )!);
  }
  const where = filters.length > 0 ? and(...filters) : undefined;
  const [{ count: total }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(quotes)
    .leftJoin(users, eq(quotes.ownerUserId, users.id))
    .where(where);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  // 越界页归一到末页：末页可能因删除变短，直接返回末页数据而不是空列表。
  const page = Math.min(requestedPage, totalPages);
  const rows = await db
    .select({
      id: quotes.id, quoteNo: quotes.quoteNo, title: quotes.title, customerName: quotes.customerName,
      status: quotes.status, currentRevisionNo: quotes.currentRevisionNo, totalCents: quotes.totalCents,
      mode: revisionMode, ownerUserId: quotes.ownerUserId, ownerName: users.displayName,
      ownerUsername: users.username, createdAt: quotes.createdAt, updatedAt: quotes.updatedAt, sortValue,
    })
    .from(quotes)
    .leftJoin(users, eq(quotes.ownerUserId, users.id))
    .where(where)
    .orderBy(desc(sortValue), desc(quotes.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  // 列表首页统计条：全部/草稿/待审批/累计含税金额/平均毛利率。
  // 只读聚合，取当前版本已落库的 breakdown（金额、红线与毛利都由既有计价规则算出），不改任何业务口径；
  // 不受搜索/状态筛选影响，保证首页统计是「整个报价库」的口径。
  // 唯一例外是回收站：与列表同口径排除已软删除报价，避免「统计 4 单、列表却还没有报价」。
  const [summaryRow] = await db
    .select({
      totalCount: sql<number>`count(*)`,
      draftCount: sql<number>`coalesce(sum(case when ${quotes.status} = 'draft' then 1 else 0 end), 0)`,
      pendingApprovalCount: sql<number>`coalesce(sum(case when ${quotes.status} = 'pending_approval' then 1 else 0 end), 0)`,
      myPendingApprovalCount: sql<number>`coalesce(sum(case when ${approvalInbox} then 1 else 0 end), 0)`,
      redlineCount: sql<number>`coalesce(sum(case when json_extract(${quoteRevisions.breakdownJson}, '$.flags.belowRedline') = 1 then 1 else 0 end), 0)`,
      totalAmountCents: sql<number>`coalesce(sum(${quotes.totalCents}), 0)`,
      averageMarginPercent: sql<number | null>`avg(coalesce(json_extract(${quoteRevisions.breakdownJson}, '$.projectSummary.marginPercent'), json_extract(${quoteRevisions.breakdownJson}, '$.totals.marginPercent')))`,
    })
    .from(quotes)
    .leftJoin(quoteRevisions, and(eq(quoteRevisions.quoteId, quotes.id), eq(quoteRevisions.revisionNo, quotes.currentRevisionNo)))
    .where(and(isNull(quotes.deletedAt), ...(scope ? [scope] : [])));
  const summary = {
    totalCount: summaryRow?.totalCount ?? 0,
    draftCount: summaryRow?.draftCount ?? 0,
    pendingApprovalCount: summaryRow?.pendingApprovalCount ?? 0,
    myPendingApprovalCount: summaryRow?.myPendingApprovalCount ?? 0,
    redlineCount: summaryRow?.redlineCount ?? 0,
    totalAmountCents: summaryRow?.totalAmountCents ?? 0,
    averageMarginPercent: summaryRow?.averageMarginPercent ?? null,
  };
  return {
    items: rows.map(({ sortValue: _sortValue, ...row }) => row),
    page,
    pageSize,
    total,
    totalPages,
    summary,
  };
}

export async function getQuoteDetail(quoteId: number, options: { currentOnly?: boolean; revisionNo?: number; /** 下游单据（合同/确认单）允许读软删报价：单据已存在不应因报价进回收站而 404 */ allowDeleted?: boolean } = {}) {
  ensureWriteSchema();
  const db = getDb();
  const quote = db
    .select({
      id: quotes.id,
      quoteNo: quotes.quoteNo,
      title: quotes.title,
      customerName: quotes.customerName,
      customerGroupId: quotes.customerGroupId,
      projectId: quotes.projectId,
      ownerUserId: quotes.ownerUserId,
      ownerName: users.displayName,
      ownerUsername: users.username,
      status: quotes.status,
      currency: quotes.currency,
      presentationJson: quotes.presentationJson,
      currentRevisionNo: quotes.currentRevisionNo,
      totalCents: quotes.totalCents,
      deletedAt: quotes.deletedAt,
      deletedBy: quotes.deletedBy,
      deletedFromStatus: quotes.deletedFromStatus,
      createdAt: quotes.createdAt,
      updatedAt: quotes.updatedAt,
    })
    .from(quotes)
    .leftJoin(users, eq(quotes.ownerUserId, users.id))
    .where(eq(quotes.id, quoteId))
    .limit(1)
    .get();
  if (!quote) {
    throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
  }
  if (quote.deletedAt && !options.allowDeleted) {
    throw new TRPCError({ code: "NOT_FOUND", message: "该报价已删除（可恢复），请在报价列表的「已删除」中恢复后再打开" });
  }
  const [revisions, events] = await Promise.all([
    db
      .select()
      .from(quoteRevisions)
      .where(and(eq(quoteRevisions.quoteId, quoteId), options.currentOnly ? eq(quoteRevisions.revisionNo, options.revisionNo ?? quote.currentRevisionNo) : undefined))
      .orderBy(desc(quoteRevisions.revisionNo)),
    options.currentOnly ? Promise.resolve([]) : db
      .select({
        id: quoteEvents.id,
        revisionNo: quoteEvents.revisionNo,
        eventType: quoteEvents.eventType,
        summary: quoteEvents.summary,
        metadataJson: quoteEvents.metadataJson,
        actorUserId: quoteEvents.actorUserId,
        actorName: users.displayName,
        actorUsername: users.username,
        createdAt: quoteEvents.createdAt,
      })
      .from(quoteEvents)
      .leftJoin(users, eq(quoteEvents.actorUserId, users.id))
      .where(eq(quoteEvents.quoteId, quoteId))
      .orderBy(desc(quoteEvents.id)),
  ]);
  const gatedRevisions = detailRevisionGates(quoteId, revisions, quote);
  const currentRevision = gatedRevisions.find(
    revision => revision.revisionNo === quote.currentRevisionNo
  ) ?? gatedRevisions[0] ?? null;
  return { quote, currentRevision, revisions: gatedRevisions, events };
}

export async function listPriceBooks() {
  const db = getDb();
  return db
    .select({
      id: quotePriceBooks.id,
      name: quotePriceBooks.name,
      version: quotePriceBooks.version,
      status: quotePriceBooks.status,
      currency: quotePriceBooks.currency,
      contentHash: quotePriceBooks.contentHash,
      note: quotePriceBooks.note,
      rulesJson: quotePriceBooks.rulesJson,
      createdBy: quotePriceBooks.createdBy,
      createdAt: quotePriceBooks.createdAt,
      activatedAt: quotePriceBooks.activatedAt,
    })
    .from(quotePriceBooks)
    .orderBy(desc(quotePriceBooks.id));
}

export async function updateQuotePresentation(
  actor: QuoteActor,
  input: { quoteId: number; presentation: QuotePresentation }
) {
  const db = getDb();
  const quote = db.select().from(quotes).where(eq(quotes.id, input.quoteId)).limit(1).get();
  if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
  assertCanEdit(actor, quote);
  assertNotDeleted(quote);
  const presentation = QuotePresentationSchema.parse(input.presentation);
  db.transaction(tx => {
    tx.update(quotes)
      .set({ presentationJson: presentation, updatedAt: new Date() })
      .where(eq(quotes.id, quote.id))
      .run();
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: quote.currentRevisionNo,
      eventType: "presentation_updated",
      summary: "更新报价单格式与对外信息",
      metadata: { fields: Object.entries(presentation).filter(([, value]) => value !== undefined && value !== "" && value !== false).map(([key]) => key) },
      actorUserId: actor.id,
    });
  });
  return presentation;
}

export async function updateQuoteMeta(
  actor: QuoteActor,
  input: { quoteId: number; title: string; customerName: string; customerGroupId?: number | null }
) {
  const db = getDb();
  const quote = db.select().from(quotes).where(eq(quotes.id, input.quoteId)).limit(1).get();
  if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
  assertCanEdit(actor, quote);
  assertNotDeleted(quote);
  if (quote.status === "archived") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "已归档报价不能修改基本信息" });
  }
  const title = input.title.trim();
  const customerName = input.customerName.trim();
  if (!title || title.length > 200) throw new TRPCError({ code: "BAD_REQUEST", message: "报价标题需为 1-200 个字符" });
  if (!customerName || customerName.length > 200) throw new TRPCError({ code: "BAD_REQUEST", message: "客户名称需为 1-200 个字符" });
  // 编辑抬头时同样启用主档自动回填：未显式传分组则按新客户名模糊匹配（不动金额/版本/状态）。
  const customerGroupId = input.customerGroupId != null ? input.customerGroupId : resolveCustomerGroupId(customerName, null);
  if (customerGroupId != null) {
    const group = db.select({ id: customerGroups.id }).from(customerGroups).where(eq(customerGroups.id, customerGroupId)).limit(1).get();
    if (!group) throw new TRPCError({ code: "BAD_REQUEST", message: "客户分组不存在" });
  }
  db.transaction(tx => {
    tx.update(quotes)
      .set({ title, customerName, customerGroupId, updatedAt: new Date() })
      .where(eq(quotes.id, quote.id))
      .run();
    writeEvent(tx, {
      quoteId: quote.id,
      revisionNo: quote.currentRevisionNo,
      eventType: "meta_updated",
      summary: "更新报价基本信息",
      metadata: { previousTitle: quote.title, previousCustomerName: quote.customerName },
      actorUserId: actor.id,
    });
  });
  return { title, customerName, customerGroupId };
}

export async function duplicateQuote(
  actor: QuoteActor,
  input: { quoteId: number; title?: string; requestId?: string }
): Promise<QuoteWriteResult> {
  // 复制会带走完整配置与成本拆分：只“可读”不够，必须能改原报价（负责人/管理员），
  // 否则项目读者可用副本绕过“仅负责人可导出”的限制。
  const access = await loadQuoteAccess(actor, input.quoteId);
  if (!canReadQuote(actor, access.quote, access.projectContext, access.grants)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在或无权访问" });
  }
  if (!buildQuoteAbility(actor, access.quote, access.projectContext, access.grants).can("update", "Quote")) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有报价负责人或管理员可以复制报价" });
  }
  return withQuoteWrite(actor, "duplicate", input, tx => {
    const quote = tx.select().from(quotes).where(eq(quotes.id, input.quoteId)).get();
    if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "报价不存在" });
    assertNotDeleted(quote);
    const revision = tx.select().from(quoteRevisions)
      .where(and(eq(quoteRevisions.quoteId, quote.id), eq(quoteRevisions.revisionNo, quote.currentRevisionNo))).get();
    if (!revision) throw new TRPCError({ code: "NOT_FOUND", message: "报价当前版本不存在，无法复制" });
    const suffix = input.title?.trim() || `${quote.title}（副本）`;
    // Synchronous nested savepoint: the outer transaction owns every copy step and its request receipt.
    const created = createQuoteRows(actor, {
      title: suffix.slice(0, 200), customerName: quote.customerName,
      customerGroupId: quote.customerGroupId, projectId: quote.projectId,
      config: revision.inputJson,
      changeNote: `复制自 ${quote.quoteNo} v${revision.revisionNo}`,
    });
    if (quote.presentationJson) {
      tx.update(quotes).set({ presentationJson: quote.presentationJson }).where(eq(quotes.id, created.quote.id)).run();
      created.quote.presentationJson = quote.presentationJson;
    }
    writeEvent(tx, {
      quoteId: created.quote.id, revisionNo: 0, eventType: "duplicated_from",
      summary: `复制自 ${quote.quoteNo} v${revision.revisionNo}`,
      metadata: { sourceQuoteId: quote.id, sourceRevisionNo: revision.revisionNo, sourceQuoteNo: quote.quoteNo },
      actorUserId: actor.id,
    });
    writeAudit(tx, {
      actorUserId: actor.id, entityId: created.quote.id, action: "quote.duplicated",
      after: { sourceQuoteId: quote.id, sourceRevisionNo: revision.revisionNo, revisionNo: 0, contentHash: created.revision.contentHash },
    });
    return created;
  });
}
