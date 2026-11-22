/**
 * openJiuwen 知识库接口（形态 A 的读取面 + 管理面）。
 *
 * 权限口径：召回/问答对全体登录用户开放（与报价读取同级）；同步状态、任务明细、
 * 手动触发同步仅管理员。问答走服务端裁剪后的脱敏资料，前端拿不到未脱敏字段。
 */
import { z } from "zod";
import { createRouter, adminQuery, protectedQuery } from "../middleware";
import { env } from "../lib/env";
import { askKnowledge, recallForQuote } from "../services/openjiuwenKbService";
import { kbSyncStatus, runOpenjiuwenKbSync } from "../services/openjiuwenKbSync";
import { getSqliteClient } from "../queries/connection";
import { ensureKbSchema } from "../services/openjiuwenKbStore";
import { aiServiceStatus } from "../services/aiServiceConfig";
import { draftWithKb, estimateWithKb, reviewQuoteWithKb } from "../services/openjiuwenKbActions";
import { getQuoteDetail } from "../services/quoteService";
import { assertContractReadable, assertQuoteReadable } from "../services/quoteAccess";
import { buildQuoteReviewSnapshot } from "../services/quoteReviewSnapshot";
import { BuilderItemSchema } from "@contracts/builder";

const quoteId = z.number().int().positive();

function quoteReview(legacy: boolean) {
  return protectedQuery.input(z.object({ quoteId })).mutation(async ({ input, ctx }) => {
    const includeHistory = env.featureOpenjiuwenKb;
    if (legacy && !includeHistory) return { enabled: false as const, data: null };
    await assertQuoteReadable(ctx.user, input.quoteId);
    const detail = await getQuoteDetail(input.quoteId);
    const data = await reviewQuoteWithKb({
      quoteId: input.quoteId,
      userId: ctx.user.id,
      signal: ctx.req.signal,
      operationTimeoutMs: 60_000,
      includeHistory,
      snapshot: buildQuoteReviewSnapshot(detail),
    });
    return { enabled: true as const, data };
  });
}

/** 队列/文档明细只回有界元数据，正文不出管理页。 */
function adminDocs(limit: number) {
  ensureKbSchema();
  return getSqliteClient()
    .prepare(
      `SELECT doc_key AS docKey, source_type AS sourceType, quote_no AS quoteNo, contract_no AS contractNo, title,
              customer_name AS customerName, status, amount_band_label AS amountBandLabel, chunk_count AS chunkCount,
              occurred_at_ms AS occurredAtMs, synced_at_ms AS syncedAtMs, content_hash AS contentHash
         FROM openjiuwen_kb_docs ORDER BY synced_at_ms DESC LIMIT ?`
    )
    .all(Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;
}

function failedJobs(limit: number) {
  ensureKbSchema();
  return getSqliteClient()
    .prepare(
      `SELECT job_key AS jobKey, source_type AS sourceType, status, attempts, last_error AS lastError,
              next_attempt_at_ms AS nextAttemptAtMs, updated_at_ms AS updatedAtMs
         FROM openjiuwen_kb_sync_jobs
        WHERE status IN ('failed','pending','syncing') ORDER BY updated_at_ms DESC LIMIT ?`
    )
    .all(Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;
}

export const openjiuwenKbRouter = createRouter({
  /** 报价详情/合同页打开时的被动召回（该客户历史 + 相似配置区间）。 */
  recall: protectedQuery
    .input(z.object({ quoteId, fresh: z.boolean().optional() }))
    .query(async ({ input, ctx }) => {
      if (!env.featureOpenjiuwenKb) return { enabled: false, data: null };
      await assertQuoteReadable(ctx.user, input.quoteId);
      const data = await recallForQuote({ quoteId: input.quoteId, userId: ctx.user.id, fresh: input.fresh });
      return { enabled: true, data };
    }),

  /** 主动问答：检索 → 重排 → 生成，答案带引用。 */
  ask: protectedQuery
    .input(
      z.object({
        question: z.string().trim().min(2, "问题太短").max(500, "问题太长"),
        quoteId: quoteId.optional(),
        contractId: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!env.featureOpenjiuwenKb) return { enabled: false as const, data: null };
      if (input.quoteId) await assertQuoteReadable(ctx.user, input.quoteId);
      if (input.contractId) await assertContractReadable(ctx.user, input.contractId);
      const data = await askKnowledge({
        question: input.question,
        quoteId: input.quoteId ?? null,
        contractId: input.contractId ?? null,
        userId: ctx.user.id,
      });
      return { enabled: true as const, data };
    }),

  /** 知识库状态：文档/切块、失败任务、水位、AI 服务可用性。 */
  status: protectedQuery.query(() => ({
    enabled: env.featureOpenjiuwenKb,
    syncEnabled: env.featureOpenjiuwenKbSync,
    aiState: aiServiceStatus().state,
    ...kbSyncStatus(),
  })),

  /** 立即同步（管理员）：手动跑一轮，便于验证与排障。 */
  syncNow: adminQuery
    .input(z.object({ batch: z.number().int().min(1).max(50).default(10) }).default({ batch: 10 }))
    .mutation(async ({ input }) => runOpenjiuwenKbSync({ batch: input.batch })),

  /** 文档清单（管理员）：核对脱敏口径与覆盖范围，不含正文。 */
  adminDocs: adminQuery
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).default({ limit: 50 }))
    .query(({ input }) => adminDocs(input.limit)),

  /** 待处理/失败任务（管理员）：定位是哪一单卡住、什么原因。 */
  adminJobs: adminQuery
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).default({ limit: 50 }))
    .query(({ input }) => failedJobs(input.limit)),

  // ── AI 动作层（层③）：起草 / 审查 / 试算，均只产建议，不落库 ──

  /**
   * AI 起草：基于知识库历史报价生成草稿建议（结构化，引用带溯源）。
   * 结果仅是建议，人工确认后由现有 Builder 保存流程写入。
   */
  draft: protectedQuery
    .input(
      z.object({
        requirement: z.string().trim().min(1, "请先写下客户需求").max(4000),
        customerName: z.string().trim().max(200).optional(),
        customerGroupId: z.number().int().positive().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!env.featureOpenjiuwenKb) return { enabled: false as const, data: null };
      const roles = listLaborRoles();
      const data = await draftWithKb({
        requirement: input.requirement,
        customerName: input.customerName ?? null,
        customerGroupId: input.customerGroupId ?? null,
        catalogRoles: roles,
        userId: ctx.user.id,
        signal: ctx.req.signal,
        operationTimeoutMs: 90_000,
      });
      return { enabled: true as const, data };
    }),

  /** 报价参谋按需归纳。自动规则检查随 quote.get 返回。 */
  summarizeReview: quoteReview(false),
  review: quoteReview(true),

  /**
   * AI 试算：输入明细行（Builder items），服务端确定性计价 + AI 汇总说明。
   * 金额全部来自现有 computeBuilderQuote，模型不算钱。
   */
  estimate: protectedQuery
    .input(
      z.object({
        items: z.array(BuilderItemSchema).min(1, "请先添加明细行").max(60),
        discountPct: z.number().min(0).max(100).default(100),
        quoteId: quoteId.nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!env.featureOpenjiuwenKb) return { enabled: false as const, data: null };
      if (input.quoteId) await assertQuoteReadable(ctx.user, input.quoteId);
      const roles = laborRolesOf();
      const data = await estimateWithKb({
        items: input.items,
        roles,
        discountPct: input.discountPct,
        taxConfig: taxConfigOf(),
        userId: ctx.user.id,
        signal: ctx.req.signal,
        operationTimeoutMs: 60_000,
      });
      return { enabled: true as const, data };
    }),
});

// ── 服务端装配辅助：价目表/税配/合同最新版（前端不传，防篡改） ──

function listLaborRoles(): Array<{ id: string; name: string; description?: string }> {
  const book = getSqliteClient()
    .prepare("SELECT rules_json AS rulesJson FROM quote_price_books WHERE status = 'active' ORDER BY id DESC LIMIT 1")
    .get() as { rulesJson: string } | undefined;
  if (!book) return [];
  try {
    const rules = JSON.parse(book.rulesJson) as { laborRoles?: Array<{ key: string; name: string; description?: string }> };
    return (rules.laborRoles ?? []).map(role => ({ id: role.key, name: role.name, description: role.description }));
  } catch {
    return [];
  }
}

function laborRolesOf(): Array<{ id: string; name: string; costPerDay: number; pricePerDay: number }> {
  const book = getSqliteClient()
    .prepare("SELECT rules_json AS rulesJson FROM quote_price_books WHERE status = 'active' ORDER BY id DESC LIMIT 1")
    .get() as { rulesJson: string } | undefined;
  if (!book) return [];
  try {
    const rules = JSON.parse(book.rulesJson) as { laborRoles?: Array<{ key: string; name: string; costDailyRate?: number; dailyRate?: number }> };
    return (rules.laborRoles ?? []).map(role => ({
      id: role.key,
      name: role.name,
      costPerDay: role.costDailyRate ?? 0,
      pricePerDay: role.dailyRate ?? 0,
    }));
  } catch {
    return [];
  }
}

function taxConfigOf() {
  const book = getSqliteClient()
    .prepare("SELECT rules_json AS rulesJson FROM quote_price_books WHERE status = 'active' ORDER BY id DESC LIMIT 1")
    .get() as { rulesJson: string } | undefined;
  if (!book) return undefined;
  try {
    const rules = JSON.parse(book.rulesJson) as Record<string, unknown>;
    const pick = (key: string, fallback: number) => (typeof rules[key] === "number" ? (rules[key] as number) : fallback);
    return {
      serviceTaxPct: pick("serviceTaxPct", 6),
      hardwareTaxPct: pick("hardwareTaxPct", 13),
      softwareLicenseTaxPct: pick("softwareLicenseTaxPct", 13),
      techDevTaxPct: pick("techDevTaxPct", 0),
      selfSoftwareEffectiveTaxPct: pick("selfSoftwareEffectiveTaxPct", 3),
      surchargeAndStampPct: pick("surchargeAndStampPct", 0.6),
      stampDutyPct: pick("stampDutyPct", 0.03),
      marginFloorPct: pick("marginFloorPct", 35),
      hardwareMarginFloorPct: pick("hardwareMarginFloorPct", 12),
      daysPerMonth: pick("daysPerMonth", 21.75),
    };
  } catch {
    return undefined;
  }
}
