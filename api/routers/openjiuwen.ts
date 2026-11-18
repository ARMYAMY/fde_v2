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
  userId: z.number().int().nullable(),
  username: z.string().nullable(),
  originLabel: z.string().nullable(),
  quoteNo: z.string().nullable(),
  contractNo: z.string().nullable(),
  errorBrief: z.string().nullable(),
  queryBrief: z.string().nullable(),
  source: z.enum(["runtime", "test"]),
});

const RecentCallsInputSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(10).max(100).default(20),
  channel: z.string().optional(),
  status: z.enum(["success", "fallback"]).optional(),
  /** 单号 / 触发人 / 入口名称的模糊搜索。 */
  search: z.string().max(120).optional(),
  /** runtime=真实调用（默认）；test=单测写入；all=全部。 */
  source: z.enum(["runtime", "test", "all"]).default("runtime"),
});

const CallStatsInputSchema = z.object({
  days: z.number().int().min(1).max(90).default(7),
  /** runtime=真实调用（默认）；test=单测写入；all=全部（仅排障时用）。 */
  source: z.enum(["runtime", "test", "all"]).default("runtime"),
});

type CallRow = z.infer<typeof CallRowSchema>;

function ensureTable(): void {
  migrateOpenJiuwenCalls(getSqliteClient());
}

function recentRows(input: z.infer<typeof RecentCallsInputSchema>): { items: CallRow[]; total: number; page: number; pageSize: number } {
  ensureTable();
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (input.channel) { conditions.push("channel = ?"); params.push(input.channel); }
  if (input.status) { conditions.push("status = ?"); params.push(input.status); }
  if (input.source !== "all") { conditions.push("source = ?"); params.push(input.source); }
  const search = (input.search ?? "").trim();
  if (search) {
    const needle = `%${search.replace(/[%_]/g, "")}%`;
    conditions.push("(quote_no LIKE ? OR contract_no LIKE ? OR username LIKE ? OR origin_label LIKE ?)");
    params.push(needle, needle, needle, needle);
  }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const db = getSqliteClient();
  const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM openjiuwen_agent_calls${where}`).get(...params) as { c: number };
  const rows = db.prepare(
    `SELECT id, request_id AS requestId, quote_id AS quoteId, contract_id AS contractId,
            channel, short_code AS shortCode, status, fallback_kind AS fallbackKind,
            tool_count AS toolCount, text_length AS textLength, latency_ms AS latencyMs,
            created_at_ms AS createdAtMs,
            user_id AS userId,
            COALESCE(NULLIF(username, CAST(user_id AS TEXT)),
              (SELECT u.username FROM users u WHERE u.id = openjiuwen_agent_calls.user_id), username) AS username,
            origin_label AS originLabel,
            quote_no AS quoteNo, contract_no AS contractNo,
            error_brief AS errorBrief, NULL AS queryBrief, source
     FROM openjiuwen_agent_calls${where}
     ORDER BY id DESC LIMIT ? OFFSET ?`
  ).all(...params, input.pageSize, (input.page - 1) * input.pageSize) as unknown[];
  return {
    items: rows.map(row => CallRowSchema.parse(row)),
    total: totalRow.c,
    page: input.page,
    pageSize: input.pageSize,
  };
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

type LatencySample = { total: number; fallback: number; latencySum: number; latencyCount: number };

function addSamples(target: LatencySample, row: LatencySample) {
  target.total += row.total;
  target.fallback += row.fallback;
  target.latencySum += row.latencySum;
  target.latencyCount += row.latencyCount;
}

function summarize({ total, fallback, latencySum, latencyCount }: LatencySample) {
  return { total, fallback, avgLatencyMs: latencyCount ? Math.round(latencySum / latencyCount) : 0 };
}

function emptySample(): LatencySample {
  return { total: 0, fallback: 0, latencySum: 0, latencyCount: 0 };
}

function statsRows(days: number, source: "runtime" | "test" | "all"): { days: DayStats[]; overall: ChannelStats[]; avgLatencyMs: number } {
  ensureTable();
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const db = getSqliteClient();
  const sourceSql = source === "all" ? "" : " AND source = ?";
  const sourceParams = source === "all" ? [] : [source];
  const dayRows = db
    .prepare(
      `SELECT date(created_at_ms / 1000, 'unixepoch', 'localtime') AS day,
              channel,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'fallback' THEN 1 ELSE 0 END) AS fallback,
              SUM(CASE WHEN latency_ms > 0 THEN latency_ms ELSE 0 END) AS latencySum,
              COUNT(CASE WHEN latency_ms > 0 THEN 1 END) AS latencyCount
       FROM openjiuwen_agent_calls
       WHERE created_at_ms >= ?${sourceSql}
       GROUP BY day, channel
       ORDER BY day DESC, channel`
    )
    .all(sinceMs, ...sourceParams) as Array<LatencySample & { day: string; channel: string }>;

  const byDay = new Map<string, { sample: LatencySample; byChannel: ChannelStats[] }>();
  const byChannel = new Map<string, LatencySample>();
  const overall = emptySample();
  for (const row of dayRows) {
    const day = byDay.get(row.day) ?? { sample: emptySample(), byChannel: [] };
    const channel = byChannel.get(row.channel) ?? emptySample();
    addSamples(day.sample, row);
    addSamples(channel, row);
    addSamples(overall, row);
    day.byChannel.push({ channel: row.channel, ...summarize(row) });
    byDay.set(row.day, day);
    byChannel.set(row.channel, channel);
  }
  return {
    days: [...byDay].map(([day, { sample, byChannel }]) => ({ day, ...summarize(sample), byChannel })),
    overall: [...byChannel].map(([channel, sample]) => ({ channel, ...summarize(sample) })).sort((a, b) => a.channel.localeCompare(b.channel)),
    avgLatencyMs: summarize(overall).avgLatencyMs,
  };
}

export const openjiuwenRouter = createRouter({
  /** 最近 N 笔调用（倒序），管理员排障用。 */
  recentCalls: adminQuery
    .input(RecentCallsInputSchema)
    .query(({ input }) => recentRows(input)),
  /** 按天 × 渠道聚合：调用量、降级率、平均耗时。 */
  callStats: adminQuery
    .input(CallStatsInputSchema)
    .query(({ input }) => statsRows(input.days, input.source)),
});
