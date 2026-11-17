/** openJiuwen 中台调用审计查询：管理员只读，聚合口径见 todo-中台调用审计落库.md。 */
import { z } from "zod";
import { createRouter, adminQuery } from "../middleware";
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenCalls } from "../../db/openjiuwen-call-schema";

const CallRowSchema = z.object({
  id: z.number().int(),
  requestId: z.string(),
  quoteId: z.number().int().nullable(),
  contractId: z.number().int().nullable(),
  channel: z.string(),
  shortCode: z.string(),
  status: z.string(),
  fallbackKind: z.string().nullable(),
  toolCount: z.number().int(),
  textLength: z.number().int(),
  latencyMs: z.number().int(),
  createdAtMs: z.number().int(),
});

const RecentCallsInputSchema = z.object({
  limit: z.number().int().min(1).max(200).default(50),
});

const CallStatsInputSchema = z.object({
  days: z.number().int().min(1).max(90).default(7),
});

type CallRow = z.infer<typeof CallRowSchema>;

function ensureTable(): void {
  migrateOpenJiuwenCalls(getSqliteClient());
}

function recentRows(limit: number): CallRow[] {
  ensureTable();
  const rows = getSqliteClient()
    .prepare(
      `SELECT id, request_id AS requestId, quote_id AS quoteId, contract_id AS contractId,
              channel, short_code AS shortCode, status, fallback_kind AS fallbackKind,
              tool_count AS toolCount, text_length AS textLength, latency_ms AS latencyMs,
              created_at_ms AS createdAtMs
       FROM openjiuwen_agent_calls
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as unknown[];
  return rows.map(row => CallRowSchema.parse(row));
}

type ChannelStats = {
  channel: string;
  total: number;
  fallback: number;
  avgLatencyMs: number;
};

type DayStats = {
  day: string;
  total: number;
  fallback: number;
  avgLatencyMs: number;
  byChannel: ChannelStats[];
};

function statsRows(days: number): { days: DayStats[]; overall: ChannelStats[] } {
  ensureTable();
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const db = getSqliteClient();
  const dayRows = db
    .prepare(
      `SELECT date(created_at_ms / 1000, 'unixepoch', 'localtime') AS day,
              channel,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'fallback' THEN 1 ELSE 0 END) AS fallback,
              CAST(AVG(latency_ms) AS INTEGER) AS avgLatencyMs
       FROM openjiuwen_agent_calls
       WHERE created_at_ms >= ?
       GROUP BY day, channel
       ORDER BY day DESC, channel`
    )
    .all(sinceMs) as Array<{ day: string; channel: string; total: number; fallback: number; avgLatencyMs: number }>;
  const overallRows = db
    .prepare(
      `SELECT channel,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'fallback' THEN 1 ELSE 0 END) AS fallback,
              CAST(AVG(latency_ms) AS INTEGER) AS avgLatencyMs
       FROM openjiuwen_agent_calls
       WHERE created_at_ms >= ?
       GROUP BY channel`
    )
    .all(sinceMs) as Array<{ channel: string; total: number; fallback: number; avgLatencyMs: number }>;

  const byDay = new Map<string, ChannelStats[]>();
  for (const row of dayRows) {
    const list = byDay.get(row.day) ?? [];
    list.push({ channel: row.channel, total: row.total, fallback: row.fallback, avgLatencyMs: row.avgLatencyMs });
    byDay.set(row.day, list);
  }
  const daysOut: DayStats[] = [...byDay.entries()].map(([day, byChannel]) => ({
    day,
    total: byChannel.reduce((sum, item) => sum + item.total, 0),
    fallback: byChannel.reduce((sum, item) => sum + item.fallback, 0),
    avgLatencyMs: byChannel.length ? Math.round(byChannel.reduce((sum, item) => sum + item.avgLatencyMs * item.total, 0) / byChannel.reduce((sum, item) => sum + item.total, 0)) : 0,
    byChannel,
  }));
  return {
    days: daysOut,
    overall: overallRows.map(row => ({ channel: row.channel, total: row.total, fallback: row.fallback, avgLatencyMs: row.avgLatencyMs })),
  };
}

export const openjiuwenRouter = createRouter({
  /** 最近 N 笔调用（倒序），管理员排障用。 */
  recentCalls: adminQuery
    .input(RecentCallsInputSchema)
    .query(({ input }) => recentRows(input.limit)),
  /** 按天 × 渠道聚合：调用量、降级率、平均耗时。 */
  callStats: adminQuery
    .input(CallStatsInputSchema)
    .query(({ input }) => statsRows(input.days)),
});
