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

const quoteId = z.number().int().positive();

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
});
