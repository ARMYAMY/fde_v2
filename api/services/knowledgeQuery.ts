import { getSqliteClient } from "../queries/connection";
import type { KnowledgeSource } from "./knowledgeIndex";
import type { StructuredIntent } from "./knowledgePolicy";
import { parseStalledDays } from "./knowledgePolicy";
import { knowledgeAccess } from "./knowledgeAccess";
import type { VisitActor } from "./visitAccessPolicy";

type RawRow = Record<string, unknown>;

export type StructuredQueryResult = {
  intent: Exclude<StructuredIntent, null>;
  description: string;
  rows: RawRow[];
  customerGroupIds: number[];
  sources: KnowledgeSource[];
};

function asNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sourceFromRow(
  row: RawRow,
  sourceType: string,
  title: string,
  excerpt: string,
  index: number,
): KnowledgeSource {
  const customerName = typeof row.customer_name === "string" ? row.customer_name : null;
  return {
    id: -(index + 1),
    sourceType,
    sourceId: asNumber(row.source_id) ?? asNumber(row.customer_id) ?? asNumber(row.customer_group_id) ?? 0,
    customerGroupId: asNumber(row.customer_group_id),
    customerId: asNumber(row.customer_id),
    customerName,
    title,
    excerpt,
    sourceUpdatedAt: asNumber(row.source_updated_at),
    href: customerName ? `/customers/${encodeURIComponent(customerName)}` : null,
    score: null,
  };
}

function queryOverdueTasks(actor: VisitActor): StructuredQueryResult {
  const access = knowledgeAccess(actor);
  const today = new Date();
  const localToday = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  const rows = getSqliteClient()
    .prepare(`
      SELECT ai.id AS source_id, ai.content, ai.due_date, ai.status, ai.priority,
             ai.customer_group_id, ai.source_visit_id AS customer_id,
             cg.name AS customer_name, ai.updated_at AS source_updated_at
      FROM action_items ai
      JOIN customer_groups cg ON cg.id = ai.customer_group_id
      WHERE ai.status IN ('open', 'in_progress')
        AND ai.due_date IS NOT NULL
        AND ai.due_date < ?
        AND ${access.task("ai")}
      ORDER BY ai.due_date, ai.priority DESC
      LIMIT 100
    `)
    .all(access.bindings, localToday) as RawRow[];
  return {
    intent: "overdue_tasks",
    description: `截至 ${localToday} 的未完成逾期任务，共 ${rows.length} 项。`,
    rows,
    customerGroupIds: [...new Set(rows.map((row) => Number(row.customer_group_id)))],
    sources: rows.map((row, index) =>
      sourceFromRow(
        row,
        "action_item",
        `${String(row.customer_name)} · 逾期任务`,
        `${String(row.content)}；截止日期：${String(row.due_date)}；状态：${String(row.status)}；优先级：${String(row.priority)}`,
        index,
      ),
    ),
  };
}

function queryStalledCustomers(query: string, actor: VisitActor): StructuredQueryResult {
  const access = knowledgeAccess(actor);
  const days = parseStalledDays(query);
  const cutoff = Math.floor((Date.now() - days * 86400000) / 1000);
  const sqlite = getSqliteClient();
  const stages = sqlite.prepare("SELECT id, name FROM stages ORDER BY `order`").all() as RawRow[];
  const matchedStage = stages.find((stage) => query.includes(String(stage.name)));
  const stageFilter = matchedStage ? "AND latest.stage_id = ?" : "";
  const params = matchedStage ? [cutoff, Number(matchedStage.id)] : [cutoff];
  const rows = sqlite
    .prepare(`
      WITH ranked AS (
        SELECT c.id, c.customer_group_id, c.stage_id,
               COALESCE(c.visit_at, c.updated_at, c.created_at) AS last_visit_at,
               ROW_NUMBER() OVER (
                 PARTITION BY c.customer_group_id
                 ORDER BY COALESCE(c.visit_at, c.updated_at, c.created_at) DESC, c.id DESC
               ) AS rn
        FROM customers c
        WHERE c.customer_group_id IS NOT NULL AND ${access.visit("c")}
      )
      SELECT cg.id AS customer_group_id, cg.name AS customer_name,
             latest.id AS customer_id, latest.last_visit_at,
             latest.last_visit_at AS source_updated_at,
             COALESCE(s.name, '未分类') AS stage_name
      FROM customer_groups cg
      LEFT JOIN ranked latest ON latest.customer_group_id = cg.id AND latest.rn = 1
      LEFT JOIN stages s ON s.id = latest.stage_id
      WHERE (latest.last_visit_at IS NULL OR latest.last_visit_at < ?)
        AND (latest.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM customers all_visits WHERE all_visits.customer_group_id = cg.id))
        ${stageFilter}
      ORDER BY latest.last_visit_at IS NOT NULL, latest.last_visit_at
    `)
    .all(access.bindings, ...params) as RawRow[];
  const nowSeconds = Math.floor(Date.now() / 1000);
  const enriched: RawRow[] = rows.map((row) => ({
    ...row,
    inactive_days: row.last_visit_at == null
      ? null
      : Math.max(0, Math.floor((nowSeconds - Number(row.last_visit_at)) / 86400)),
  }));
  return {
    intent: "stalled_customers",
    description: `${matchedStage ? `处于“${String(matchedStage.name)}”且` : ""}超过 ${days} 天没有拜访推进记录的客户，共 ${enriched.length} 个。`,
    rows: enriched,
    customerGroupIds: enriched.map((row) => Number(row.customer_group_id)),
    sources: enriched.map((row, index) =>
      sourceFromRow(
        row,
        "customer_profile",
        `${String(row.customer_name)} · 最近推进时间`,
        row.inactive_days == null
          ? `当前数据库中没有可确认的拜访时间，按“超过 ${days} 天未推进”纳入。`
          : `当前阶段：${String(row.stage_name)}；最近一次可确认活动距今 ${String(row.inactive_days)} 天。`,
        index,
      ),
    ),
  };
}

function queryStageCustomers(query: string, actor: VisitActor): StructuredQueryResult {
  const access = knowledgeAccess(actor);
  const sqlite = getSqliteClient();
  const stages = sqlite.prepare("SELECT id, name FROM stages ORDER BY `order`").all() as RawRow[];
  const matchedStage = stages.find((stage) => query.includes(String(stage.name)));
  const where = matchedStage
    ? "WHERE ranked.stage_id = ? AND ranked.rn = 1"
    : "WHERE ranked.rn = 1";
  const params = matchedStage ? [Number(matchedStage.id)] : [];
  const rows = sqlite
    .prepare(`
      WITH ranked AS (
        SELECT c.id AS customer_id, c.customer_group_id, c.stage_id,
               COALESCE(c.visit_at, c.updated_at, c.created_at) AS source_updated_at,
               ROW_NUMBER() OVER (
                 PARTITION BY c.customer_group_id
                 ORDER BY COALESCE(c.visit_at, c.updated_at, c.created_at) DESC, c.id DESC
               ) AS rn
        FROM customers c
        WHERE c.customer_group_id IS NOT NULL AND ${access.visit("c")}
      )
      SELECT ranked.customer_id, ranked.customer_group_id, ranked.source_updated_at,
             cg.name AS customer_name, COALESCE(s.name, '未分类') AS stage_name
      FROM ranked
      JOIN customer_groups cg ON cg.id = ranked.customer_group_id
      LEFT JOIN stages s ON s.id = ranked.stage_id
      ${where}
      ORDER BY s.\`order\`, cg.name
    `)
    .all(access.bindings, ...params) as RawRow[];

  const label = matchedStage ? String(matchedStage.name) : "全部阶段";
  return {
    intent: "stage_customers",
    description: `${label}客户，共 ${rows.length} 个。`,
    rows,
    customerGroupIds: rows.map((row) => Number(row.customer_group_id)),
    sources: rows.map((row, index) =>
      sourceFromRow(
        row,
        "customer_profile",
        `${String(row.customer_name)} · 当前阶段`,
        `当前主要阶段：${String(row.stage_name)}`,
        index,
      ),
    ),
  };
}

function queryOverview(actor: VisitActor): StructuredQueryResult {
  const access = knowledgeAccess(actor);
  const sqlite = getSqliteClient();
  const row = sqlite.prepare(`
    SELECT
      (SELECT count(*) FROM customer_groups cg WHERE
        NOT EXISTS (SELECT 1 FROM customers cv WHERE cv.customer_group_id = cg.id)
        OR EXISTS (SELECT 1 FROM customers cv WHERE cv.customer_group_id = cg.id AND ${access.visit("cv")})) AS customer_groups,
      (SELECT count(*) FROM customers cv WHERE ${access.visit("cv")}) AS visits,
      (SELECT count(*) FROM action_items ai WHERE status IN ('open', 'in_progress') AND ${access.task("ai")}) AS active_tasks,
      (SELECT count(*) FROM action_items ai WHERE status = 'done' AND ${access.task("ai")}) AS completed_tasks,
      (SELECT count(*) FROM milestones mi WHERE ${access.milestone("mi")}) AS milestones
  `).get(access.bindings) as RawRow;
  return {
    intent: "overview",
    description: "基于当前数据库的业务概览。",
    rows: [row],
    customerGroupIds: [],
    sources: [
      {
        id: -1,
        sourceType: "database_statistics",
        sourceId: 0,
        customerGroupId: null,
        customerId: null,
        customerName: null,
        title: "数据库实时统计",
        excerpt: `客户组 ${String(row.customer_groups)} 个；拜访记录 ${String(row.visits)} 条；进行中任务 ${String(row.active_tasks)} 项；已完成任务 ${String(row.completed_tasks)} 项；里程碑 ${String(row.milestones)} 个。`,
        sourceUpdatedAt: null,
        href: null,
        score: null,
      },
    ],
  };
}

export function runStructuredQuery(
  intent: Exclude<StructuredIntent, null>,
  query: string,
  actor: VisitActor,
): StructuredQueryResult {
  if (intent === "overdue_tasks") return queryOverdueTasks(actor);
  if (intent === "stalled_customers") return queryStalledCustomers(query, actor);
  if (intent === "stage_customers") return queryStageCustomers(query, actor);
  return queryOverview(actor);
}
