import { createHash } from "node:crypto";
import { getSqliteClient } from "../queries/connection";
import { extractKnowledgeTerms } from "./knowledgePolicy";
import { knowledgeAccess } from "./knowledgeAccess";
import type { VisitActor } from "./visitAccessPolicy";

type RawRow = Record<string, unknown>;

type SourceChunk = {
  sourceKey: string;
  sourceType: string;
  sourceId: number;
  chunkIndex: number;
  customerGroupId: number | null;
  customerId: number | null;
  customerName: string | null;
  title: string;
  content: string;
  contentHash: string;
  sourceUpdatedAt: number | null;
};

export type KnowledgeSource = {
  id: number;
  sourceType: string;
  sourceId: number;
  customerGroupId: number | null;
  customerId: number | null;
  customerName: string | null;
  title: string;
  excerpt: string;
  sourceUpdatedAt: number | null;
  href: string | null;
  score: number | null;
};

const SOURCE_TYPE_LABELS: Record<string, string> = {
  customer_profile: "客户资料",
  transcript: "拜访原稿",
  visit_summary: "拜访总结",
  action_item: "承诺任务",
  pain_point: "客户痛点",
  faq: "FAQ",
  talk_track: "沟通话术",
  risk: "风险",
  ai_opportunity: "AI 场景",
  stakeholder: "关键人",
  weekly_progress: "周进展",
  milestone: "里程碑",
};

function asText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function asNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function compact(parts: Array<string | null | undefined>): string {
  return parts.map((part) => part?.trim()).filter(Boolean).join("\n");
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function splitContent(content: string, maxLength = 1400, overlap = 120): string[] {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxLength) return [normalized];

  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + maxLength);
    if (end < normalized.length) {
      const boundary = Math.max(
        normalized.lastIndexOf("\n", end),
        normalized.lastIndexOf("。", end),
        normalized.lastIndexOf("；", end),
      );
      if (boundary > start + Math.floor(maxLength * 0.6)) end = boundary + 1;
    }
    chunks.push(normalized.slice(start, end).trim());
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks.filter(Boolean);
}

function addSource(
  target: SourceChunk[],
  source: Omit<SourceChunk, "sourceKey" | "chunkIndex" | "contentHash">,
) {
  splitContent(source.content).forEach((content, chunkIndex) => {
    target.push({
      ...source,
      sourceKey: `${source.sourceType}:${source.sourceId}:${chunkIndex}`,
      chunkIndex,
      content,
      contentHash: hashText(content),
    });
  });
}

function queryRows(sql: string): RawRow[] {
  return getSqliteClient().prepare(sql).all() as RawRow[];
}

function buildSourceChunks(): SourceChunk[] {
  const chunks: SourceChunk[] = [];
  const customerRows = queryRows(`
    SELECT c.id, c.name, c.industry, c.summary, c.data, c.meeting_context,
           c.visit_purpose, c.customer_group_id, c.updated_at, c.visit_at,
           COALESCE(g.name, c.name) AS customer_name
    FROM customers c
    LEFT JOIN customer_groups g ON g.id = c.customer_group_id
  `);
  const customerMap = new Map<number, RawRow>();

  for (const row of customerRows) {
    const id = asNumber(row.id);
    if (id == null) continue;
    customerMap.set(id, row);
    addSource(chunks, {
      sourceType: "customer_profile",
      sourceId: id,
      customerGroupId: asNumber(row.customer_group_id),
      customerId: id,
      customerName: asText(row.customer_name) || asText(row.name),
      title: `${asText(row.customer_name) || asText(row.name)} · 客户资料`,
      content: compact([
        row.industry ? `行业：${asText(row.industry)}` : "",
        row.summary ? `摘要：${asText(row.summary)}` : "",
        row.visit_purpose ? `拜访目的：${asText(row.visit_purpose)}` : "",
        row.meeting_context ? `会议背景：${asText(row.meeting_context)}` : "",
        row.data ? `结构化资料：${asText(row.data)}` : "",
      ]),
      sourceUpdatedAt: asNumber(row.updated_at) ?? asNumber(row.visit_at),
    });
  }

  const addCustomerRows = (
    sql: string,
    sourceType: string,
    title: (row: RawRow, customer: RawRow) => string,
    content: (row: RawRow) => string,
  ) => {
    for (const row of queryRows(sql)) {
      const sourceId = asNumber(row.id);
      const customerId = asNumber(row.customer_id);
      const customer = customerId == null ? undefined : customerMap.get(customerId);
      if (sourceId == null || !customer) continue;
      addSource(chunks, {
        sourceType,
        sourceId,
        customerGroupId: asNumber(customer.customer_group_id),
        customerId,
        customerName: asText(customer.customer_name) || asText(customer.name),
        title: title(row, customer),
        content: content(row),
        sourceUpdatedAt: asNumber(row.updated_at) ?? asNumber(row.created_at),
      });
    }
  };

  addCustomerRows(
    "SELECT id, customer_id, content, created_at FROM transcripts",
    "transcript",
    (_row, customer) => `${asText(customer.customer_name)} · 拜访原稿`,
    (row) => asText(row.content),
  );
  addCustomerRows(
    "SELECT id, customer_id, summary_json, created_at FROM visit_summaries WHERE is_current = 1 AND stale = 0 AND status = 'done'",
    "visit_summary",
    (_row, customer) => `${asText(customer.customer_name)} · 拜访总结`,
    (row) => asText(row.summary_json),
  );
  addCustomerRows(
    "SELECT id, customer_id, pain, impact, evidence_quote, evidence_conclusion, updated_at, created_at FROM pain_points",
    "pain_point",
    (row, customer) => `${asText(customer.customer_name)} · 痛点：${asText(row.pain)}`,
    (row) => compact([asText(row.pain), asText(row.impact), asText(row.evidence_quote), asText(row.evidence_conclusion)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, question, answer, risk, updated_at, created_at FROM faq_items",
    "faq",
    (row, customer) => `${asText(customer.customer_name)} · FAQ：${asText(row.question)}`,
    (row) => compact([`问题：${asText(row.question)}`, `回答：${asText(row.answer)}`, row.risk ? `风险：${asText(row.risk)}` : ""]),
  );
  addCustomerRows(
    "SELECT id, customer_id, scene, script, intent, risk, updated_at, created_at FROM talk_tracks",
    "talk_track",
    (row, customer) => `${asText(customer.customer_name)} · 话术：${asText(row.scene) || "通用"}`,
    (row) => compact([asText(row.script), asText(row.intent), asText(row.risk)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, risk, level, category, mitigation, updated_at, created_at FROM risk_items",
    "risk",
    (row, customer) => `${asText(customer.customer_name)} · 风险：${asText(row.risk)}`,
    (row) => compact([asText(row.risk), `等级：${asText(row.level)}`, asText(row.category), asText(row.mitigation)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, scenario, value, difficulty, risk, updated_at, created_at FROM ai_opportunities",
    "ai_opportunity",
    (row, customer) => `${asText(customer.customer_name)} · AI 场景：${asText(row.scenario)}`,
    (row) => compact([asText(row.scenario), asText(row.value), asText(row.difficulty), asText(row.risk)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, role, speaker, attitude, concerns, evidence_quote, updated_at, created_at FROM stakeholders",
    "stakeholder",
    (row, customer) => `${asText(customer.customer_name)} · 关键人：${asText(row.speaker) || asText(row.role)}`,
    (row) => compact([asText(row.role), asText(row.speaker), asText(row.attitude), asText(row.concerns), asText(row.evidence_quote)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, week_start, customer_dynamic, our_action, next_plan, blockers, resolution, updated_at, created_at FROM weekly_progress",
    "weekly_progress",
    (row, customer) => `${asText(customer.customer_name)} · 周进展 ${asText(row.week_start)}`,
    (row) => compact([asText(row.customer_dynamic), asText(row.our_action), asText(row.next_plan), asText(row.blockers), asText(row.resolution)]),
  );
  addCustomerRows(
    "SELECT id, customer_id, title, date, status, note, updated_at, created_at FROM milestones",
    "milestone",
    (row, customer) => `${asText(customer.customer_name)} · 里程碑：${asText(row.title)}`,
    (row) => compact([asText(row.title), `日期：${asText(row.date)}`, `状态：${asText(row.status)}`, asText(row.note)]),
  );

  const groupRows = queryRows("SELECT id, name FROM customer_groups");
  const groupMap = new Map(groupRows.map((row) => [asNumber(row.id), asText(row.name)]));
  for (const row of queryRows(`
    SELECT id, customer_group_id, source_visit_id, content, owner, due_date,
           status, priority, evidence_quote, notes, updated_at, created_at
    FROM action_items
  `)) {
    const sourceId = asNumber(row.id);
    if (sourceId == null) continue;
    const customerId = asNumber(row.source_visit_id);
    const customer = customerId == null ? undefined : customerMap.get(customerId);
    const groupId = asNumber(row.customer_group_id);
    const customerName = groupMap.get(groupId) || (customer ? asText(customer.customer_name) : "") || null;
    addSource(chunks, {
      sourceType: "action_item",
      sourceId,
      customerGroupId: groupId,
      customerId,
      customerName,
      title: `${customerName || "未知客户"} · 承诺任务`,
      content: compact([
        asText(row.content),
        `负责人类型：${asText(row.owner)}`,
        row.due_date ? `截止日期：${asText(row.due_date)}` : "",
        `状态：${asText(row.status)}`,
        `优先级：${asText(row.priority)}`,
        asText(row.evidence_quote),
        asText(row.notes),
      ]),
      sourceUpdatedAt: asNumber(row.updated_at) ?? asNumber(row.created_at),
    });
  }

  return chunks;
}

function assertSchema() {
  const row = getSqliteClient()
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('knowledge_chunks', 'knowledge_chunks_fts')")
    .get() as { n: number };
  if (row.n !== 2) {
    throw new Error("知识索引尚未初始化，请先执行 migrate-knowledge");
  }
}

function fingerprint(chunks: SourceChunk[]): string {
  const material = chunks
    .map((chunk) => [
      chunk.sourceKey,
      chunk.contentHash,
      chunk.title,
      chunk.customerName ?? "",
      chunk.customerGroupId ?? "",
      chunk.sourceUpdatedAt ?? "",
    ].join(":"))
    .sort()
    .join("|");
  return hashText(material);
}

function readMeta(key: string): string | null {
  const row = getSqliteClient()
    .prepare("SELECT value FROM knowledge_index_meta WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function rebuildWithChunks(chunks: SourceChunk[], sourceFingerprint: string) {
  const sqlite = getSqliteClient();
  const insertChunk = sqlite.prepare(`
    INSERT INTO knowledge_chunks (
      source_key, source_type, source_id, chunk_index, customer_group_id,
      customer_id, customer_name, title, content, content_hash, source_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFts = sqlite.prepare(
    "INSERT INTO knowledge_chunks_fts (rowid, title, content) VALUES (?, ?, ?)",
  );
  const writeMeta = sqlite.prepare(`
    INSERT INTO knowledge_index_meta (key, value, updated_at)
    VALUES (?, ?, unixepoch())
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()
  `);

  sqlite.transaction(() => {
    sqlite.exec("DELETE FROM knowledge_chunks_fts; DELETE FROM knowledge_chunks;");
    for (const chunk of chunks) {
      const result = insertChunk.run(
        chunk.sourceKey,
        chunk.sourceType,
        chunk.sourceId,
        chunk.chunkIndex,
        chunk.customerGroupId,
        chunk.customerId,
        chunk.customerName,
        chunk.title,
        chunk.content,
        chunk.contentHash,
        chunk.sourceUpdatedAt,
      );
      insertFts.run(Number(result.lastInsertRowid), chunk.title, chunk.content);
    }
    writeMeta.run("source_fingerprint", sourceFingerprint);
    writeMeta.run("last_rebuild_at", new Date().toISOString());
  })();
}

export function rebuildKnowledgeIndex() {
  assertSchema();
  const chunks = buildSourceChunks();
  const sourceFingerprint = fingerprint(chunks);
  rebuildWithChunks(chunks, sourceFingerprint);
  return { count: chunks.length, fingerprint: sourceFingerprint };
}

export function ensureKnowledgeIndex() {
  assertSchema();
  const chunks = buildSourceChunks();
  const sourceFingerprint = fingerprint(chunks);
  const current = readMeta("source_fingerprint");
  if (current !== sourceFingerprint) {
    rebuildWithChunks(chunks, sourceFingerprint);
    return { count: chunks.length, rebuilt: true };
  }
  return { count: chunks.length, rebuilt: false };
}

function excerpt(content: string, terms: string[]): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  const lower = normalized.toLowerCase();
  const positions = terms
    .map((term) => lower.indexOf(term.toLowerCase()))
    .filter((position) => position >= 0);
  const position = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, position - 90);
  const end = Math.min(normalized.length, start + 420);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

function toSource(row: RawRow, terms: string[]): KnowledgeSource {
  const customerName = asText(row.customer_name) || null;
  const sourceType = asText(row.source_type);
  const title = asText(row.title);
  return {
    id: Number(row.id),
    sourceType,
    sourceId: Number(row.source_id),
    customerGroupId: asNumber(row.customer_group_id),
    customerId: asNumber(row.customer_id),
    customerName,
    title: title || SOURCE_TYPE_LABELS[sourceType] || "知识片段",
    excerpt: excerpt(asText(row.content), terms),
    sourceUpdatedAt: asNumber(row.source_updated_at),
    href: customerName ? `/customers/${encodeURIComponent(customerName)}` : null,
    score: row.score == null ? null : Number(row.score),
  };
}

export function searchKnowledge(
  query: string,
  actor: VisitActor,
  options?: { customerGroupIds?: number[]; limit?: number },
): KnowledgeSource[] {
  ensureKnowledgeIndex();
  const sqlite = getSqliteClient();
  const terms = extractKnowledgeTerms(query);
  const access = knowledgeAccess(actor);
  const limit = Math.min(20, Math.max(1, options?.limit ?? 12));
  const groupIds = [...new Set(options?.customerGroupIds ?? [])].filter(Number.isInteger);
  const groupSql = groupIds.length
    ? ` AND k.customer_group_id IN (${groupIds.map(() => "?").join(",")})`
    : "";
  const rows: RawRow[] = [];
  const seen = new Set<number>();

  const ftsTerms = terms.filter((term) => [...term].length >= 3);
  if (ftsTerms.length) {
    const match = ftsTerms.map((term) => `"${term.replace(/"/g, '""')}"`).join(" OR ");
    const ftsRows = sqlite
      .prepare(`
        SELECT k.*, bm25(knowledge_chunks_fts, 4.0, 1.0) AS score
        FROM knowledge_chunks_fts
        JOIN knowledge_chunks k ON k.id = knowledge_chunks_fts.rowid
        WHERE knowledge_chunks_fts MATCH ?${groupSql} AND ${access.chunk}
        ORDER BY score
        LIMIT ?
      `)
      .all(access.bindings, match, ...groupIds, limit) as RawRow[];
    for (const row of ftsRows) {
      const id = Number(row.id);
      if (!seen.has(id)) {
        seen.add(id);
        rows.push(row);
      }
    }
  }

  if (rows.length < limit) {
    const likeTerms = (terms.length ? terms : [query.trim()]).slice(0, 6);
    const likeSql = likeTerms.map(() => "(lower(k.title) LIKE ? OR lower(k.content) LIKE ?)").join(" OR ");
    const params = likeTerms.flatMap((term) => {
      const pattern = `%${term.toLowerCase()}%`;
      return [pattern, pattern];
    });
    const likeRows = sqlite
      .prepare(`
        SELECT k.*, NULL AS score
        FROM knowledge_chunks k
        WHERE (${likeSql})${groupSql} AND ${access.chunk}
        ORDER BY k.source_updated_at DESC, k.id DESC
        LIMIT ?
      `)
      .all(access.bindings, ...params, ...groupIds, limit * 2) as RawRow[];
    for (const row of likeRows) {
      const id = Number(row.id);
      if (!seen.has(id) && rows.length < limit) {
        seen.add(id);
        rows.push(row);
      }
    }
  }

  return rows.slice(0, limit).map((row) => toSource(row, terms));
}

export function getKnowledgeIndexStatus() {
  assertSchema();
  const sqlite = getSqliteClient();
  const chunks = buildSourceChunks();
  const sourceFingerprint = fingerprint(chunks);
  const indexedFingerprint = readMeta("source_fingerprint");
  const count = sqlite.prepare("SELECT count(*) AS n FROM knowledge_chunks").get() as { n: number };
  return {
    totalChunks: count.n,
    sourceChunks: chunks.length,
    pendingSync: sourceFingerprint === indexedFingerprint ? 0 : Math.abs(chunks.length - count.n) || 1,
    lastRebuildAt: readMeta("last_rebuild_at"),
    fts5: true,
  };
}
