import { getSqliteClient } from "../queries/connection";
import type { KnowledgeSource } from "./knowledgeIndex";
import type { StructuredIntent } from "./knowledgePolicy";
import { parseStalledDays } from "./knowledgePolicy";
import type { KnowledgeCustomerScope } from "./knowledgeCustomerScope";

type RawRow = Record<string, unknown>;

export type StructuredQueryResult = {
  intent: Exclude<StructuredIntent, null>;
  description: string;
  rows: RawRow[];
  customerGroupIds: number[];
  sources: KnowledgeSource[];
};

function asNumber(value: unknown): number | null {
  if (value == null) return null;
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

function queryOverdueTasks(scope: KnowledgeCustomerScope | null): StructuredQueryResult {
  const today = new Date();
  const localToday = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  const conditions = [
    "ai.status IN ('open', 'in_progress')",
    "ai.due_date IS NOT NULL",
    "ai.due_date < ?",
  ];
  // 参数顺序必须跟随 SQL 文本占位符：due_date 先于可选客户条件。
  const params: unknown[] = [localToday];
  if (scope?.customerGroupId != null) {
    conditions.push("ai.customer_group_id = ?");
    params.push(scope.customerGroupId);
  } else if (scope?.customerId != null) {
    conditions.push("ai.source_visit_id = ?");
    params.push(scope.customerId);
  }
  const rows = getSqliteClient()
    .prepare(`
      SELECT ai.id AS source_id, ai.content, ai.due_date, ai.status, ai.priority,
             ai.customer_group_id, ai.source_visit_id AS customer_id,
             COALESCE(c.name, cg.name) AS customer_name, ai.updated_at AS source_updated_at
      FROM action_items ai
      JOIN customer_groups cg ON cg.id = ai.customer_group_id
      LEFT JOIN customers c ON c.id = ai.source_visit_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY ai.due_date, ai.priority DESC
      LIMIT 100
    `)
    .all(...params) as RawRow[];
  return {
    intent: "overdue_tasks",
    description: `${scope ? `${scope.customerName} ` : ""}截至 ${localToday} 的未完成逾期任务，共 ${rows.length} 项。`,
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

function queryStalledCustomers(query: string, scope: KnowledgeCustomerScope | null): StructuredQueryResult {
  const days = parseStalledDays(query);
  const cutoff = Math.floor((Date.now() - days * 86400000) / 1000);
  const sqlite = getSqliteClient();
  const stages = sqlite.prepare("SELECT id, name FROM stages ORDER BY `order`").all() as RawRow[];
  const matchedStage = stages.find((stage) => query.includes(String(stage.name)));
  const rankedConditions = ["c.customer_group_id IS NOT NULL"];
  const rankedParams: unknown[] = [];
  if (scope?.customerGroupId != null) {
    rankedConditions.push("c.customer_group_id = ?");
    rankedParams.push(scope.customerGroupId);
  }
  const conditions = ["(latest.last_visit_at IS NULL OR latest.last_visit_at < ?)"];
  const params: unknown[] = [cutoff];
  if (matchedStage) {
    conditions.push("latest.stage_id = ?");
    params.push(Number(matchedStage.id));
  }
  if (scope?.customerId != null && scope.customerGroupId == null) {
    conditions.push("latest.id = ?");
    params.push(scope.customerId);
  }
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
        WHERE ${rankedConditions.join(" AND ")}
      )
      SELECT cg.id AS customer_group_id, cg.name AS customer_name,
             latest.id AS customer_id, latest.last_visit_at,
             latest.last_visit_at AS source_updated_at,
             COALESCE(s.name, '未分类') AS stage_name
      FROM customer_groups cg
      LEFT JOIN ranked latest ON latest.customer_group_id = cg.id AND latest.rn = 1
      LEFT JOIN stages s ON s.id = latest.stage_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY latest.last_visit_at IS NOT NULL, latest.last_visit_at
    `)
    .all(...rankedParams, ...params) as RawRow[];
  const nowSeconds = Math.floor(Date.now() / 1000);
  const enriched: RawRow[] = rows.map((row) => ({
    ...row,
    inactive_days: row.last_visit_at == null
      ? null
      : Math.max(0, Math.floor((nowSeconds - Number(row.last_visit_at)) / 86400)),
  }));
  return {
    intent: "stalled_customers",
    description: `${scope ? `${scope.customerName} ` : ""}${matchedStage ? `处于“${String(matchedStage.name)}”且` : ""}超过 ${days} 天没有拜访推进记录的客户，共 ${enriched.length} 个。`,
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

function queryStageCustomers(query: string, scope: KnowledgeCustomerScope | null): StructuredQueryResult {
  const sqlite = getSqliteClient();
  const stages = sqlite.prepare("SELECT id, name FROM stages ORDER BY `order`").all() as RawRow[];
  const matchedStage = stages.find((stage) => query.includes(String(stage.name)));
  const conditions = ["ranked.rn = 1"];
  const params: unknown[] = [];
  if (matchedStage) {
    conditions.push("ranked.stage_id = ?");
    params.push(Number(matchedStage.id));
  }
  if (scope?.customerGroupId != null) {
    conditions.push("ranked.customer_group_id = ?");
    params.push(scope.customerGroupId);
  } else if (scope?.customerId != null) {
    conditions.push("ranked.customer_id = ?");
    params.push(scope.customerId);
  }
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
        WHERE c.customer_group_id IS NOT NULL
      )
      SELECT ranked.customer_id, ranked.customer_group_id, ranked.source_updated_at,
             cg.name AS customer_name, COALESCE(s.name, '未分类') AS stage_name
      FROM ranked
      JOIN customer_groups cg ON cg.id = ranked.customer_group_id
      LEFT JOIN stages s ON s.id = ranked.stage_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY s.\`order\`, cg.name
    `)
    .all(...params) as RawRow[];

  const label = matchedStage ? String(matchedStage.name) : "全部阶段";
  return {
    intent: "stage_customers",
    description: `${scope ? `${scope.customerName} · ` : ""}${label}客户，共 ${rows.length} 个。`,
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

function queryOverview(scope: KnowledgeCustomerScope | null): StructuredQueryResult {
  const sqlite = getSqliteClient();
  if (scope) {
    const customerId = scope.customerId ?? -1;
    const groupId = scope.customerGroupId ?? null;
    const row = sqlite.prepare(`
      SELECT
        (SELECT count(*) FROM customer_groups WHERE @groupId IS NOT NULL AND id = @groupId) AS customer_groups,
        (SELECT count(*) FROM customers
          WHERE id = @customerId OR (@groupId IS NOT NULL AND customer_group_id = @groupId)) AS visits,
        (SELECT count(*) FROM action_items
          WHERE status IN ('open', 'in_progress')
            AND (source_visit_id = @customerId OR (@groupId IS NOT NULL AND customer_group_id = @groupId))) AS active_tasks,
        (SELECT count(*) FROM action_items
          WHERE status = 'done'
            AND (source_visit_id = @customerId OR (@groupId IS NOT NULL AND customer_group_id = @groupId))) AS completed_tasks,
        (SELECT count(*) FROM milestones
          WHERE customer_id IN (
            SELECT id FROM customers
            WHERE id = @customerId OR (@groupId IS NOT NULL AND customer_group_id = @groupId)
          )) AS milestones
    `).get({ customerId, groupId }) as RawRow;
    return {
      intent: "overview",
      description: `${scope.customerName} 的业务概览。`,
      rows: [row],
      customerGroupIds: scope.customerGroupId == null ? [] : [scope.customerGroupId],
      sources: [
        {
          id: -1,
          sourceType: "database_statistics",
          sourceId: 0,
          customerGroupId: scope.customerGroupId,
          customerId: scope.customerId,
          customerName: scope.customerName,
          title: `${scope.customerName} · 实时统计`,
          excerpt: `客户组 ${String(row.customer_groups)} 个；拜访记录 ${String(row.visits)} 条；进行中任务 ${String(row.active_tasks)} 项；已完成任务 ${String(row.completed_tasks)} 项；里程碑 ${String(row.milestones)} 个。`,
          sourceUpdatedAt: null,
          href: null,
          score: null,
        },
      ],
    };
  }

  const row = sqlite.prepare(`
    SELECT
      (SELECT count(*) FROM customer_groups) AS customer_groups,
      (SELECT count(*) FROM customers) AS visits,
      (SELECT count(*) FROM action_items WHERE status IN ('open', 'in_progress')) AS active_tasks,
      (SELECT count(*) FROM action_items WHERE status = 'done') AS completed_tasks,
      (SELECT count(*) FROM milestones) AS milestones
  `).get() as RawRow;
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
  scope: KnowledgeCustomerScope | null = null,
): StructuredQueryResult {
  if (intent === "overdue_tasks") return queryOverdueTasks(scope);
  if (intent === "stalled_customers") return queryStalledCustomers(query, scope);
  if (intent === "stage_customers") return queryStageCustomers(query, scope);
  return queryOverview(scope);
}
