/**
 * openJiuwen 知识库存储层：文档 / 切块向量 / 同步任务 / 水位。
 *
 * 选 SQLite + 应用层余弦（不引 pgvector/Milvus）：团队报价历史量级在千级文档，
 * 召回先按 metadata（客户、时间、来源）过滤，再算余弦，运维成本为零。
 */
import { getSqliteClient } from "../queries/connection";
import { migrateOpenjiuwenKb } from "../../db/openjiuwen-kb-schema";
import type { RenderedSnapshot } from "./openjiuwenKbSanitizer";

export type JobStatus = "pending" | "syncing" | "synced" | "skipped" | "failed";

export type SyncJob = {
  id: number;
  jobKey: string;
  sourceType: "quote_revision" | "quote_contract";
  quoteId: number | null;
  revisionNo: number | null;
  contractId: number | null;
  status: JobStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAtMs: number;
};

export type ChunkRow = {
  id: number;
  docId: number;
  docKey: string;
  chunkIndex: number;
  text: string;
  embedding: number[];
  embeddingNorm: number;
  sourceType: string;
  customerGroupId: number | null;
  customerAlias: string;
  quoteId: number | null;
  contractId: number | null;
  status: string;
  amountBandLabel: string;
  amountBandMinCents: number;
  amountBandMaxCents: number;
  occurredAtMs: number;
};

export type DocRow = {
  id: number;
  docKey: string;
  sourceType: string;
  quoteId: number | null;
  revisionNo: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  customerName: string | null;
  customerGroupId: number | null;
  customerAlias: string;
  status: string;
  amountBandLabel: string;
  amountBandMinCents: number;
  amountBandMaxCents: number;
  occurredAtMs: number;
  contentHash: string;
  body: string;
  embeddingModel: string;
  chunkCount: number;
  syncedAtMs: number;
};

export function ensureKbSchema(): void {
  migrateOpenjiuwenKb(getSqliteClient());
}

export function getSyncState(key: string): string | null {
  ensureKbSchema();
  const row = getSqliteClient()
    .prepare("SELECT value FROM openjiuwen_kb_sync_state WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSyncState(key: string, value: string, now = Date.now()): void {
  ensureKbSchema();
  getSqliteClient()
    .prepare(
      "INSERT INTO openjiuwen_kb_sync_state(key, value, updated_at_ms) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms"
    )
    .run(key, value, now);
}

/**
 * 入队：同键重复入队只重置待执行状态（内容哈希相同的重跑会被跳过，不会重复花向量额度）。
 * `syncing` 状态的现有任务不被抢占，避免并发 worker 双写。
 */
export function enqueueSyncJob(input: {
  jobKey: string;
  sourceType: "quote_revision" | "quote_contract";
  quoteId?: number | null;
  revisionNo?: number | null;
  contractId?: number | null;
  now?: number;
}): void {
  ensureKbSchema();
  const now = input.now ?? Date.now();
  getSqliteClient()
    .prepare(
      `INSERT INTO openjiuwen_kb_sync_jobs
         (job_key, source_type, quote_id, revision_no, contract_id, status, attempts, next_attempt_at_ms, created_at_ms, updated_at_ms)
       VALUES (?,?,?,?,?, 'pending', 0, 0, ?, ?)
       ON CONFLICT(job_key) DO UPDATE SET
         status = CASE WHEN openjiuwen_kb_sync_jobs.status = 'syncing' THEN 'syncing' ELSE 'pending' END,
         attempts = CASE WHEN openjiuwen_kb_sync_jobs.status = 'syncing' THEN openjiuwen_kb_sync_jobs.attempts ELSE 0 END,
         next_attempt_at_ms = CASE WHEN openjiuwen_kb_sync_jobs.status = 'syncing' THEN openjiuwen_kb_sync_jobs.next_attempt_at_ms ELSE 0 END,
         updated_at_ms = excluded.updated_at_ms`
    )
    .run(
      input.jobKey,
      input.sourceType,
      input.quoteId ?? null,
      input.revisionNo ?? null,
      input.contractId ?? null,
      now,
      now
    );
}

/** 领取到期任务（pending/synced 重跑/failed 退避到期），标记 syncing。 */
export function claimSyncJobs(limit: number, now = Date.now()): SyncJob[] {
  ensureKbSchema();
  const db = getSqliteClient();
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, job_key AS jobKey, source_type AS sourceType, quote_id AS quoteId, revision_no AS revisionNo,
                contract_id AS contractId, status, attempts, last_error AS lastError, next_attempt_at_ms AS nextAttemptAtMs
           FROM openjiuwen_kb_sync_jobs
          WHERE status IN ('pending','failed') AND next_attempt_at_ms <= ?
          ORDER BY id ASC LIMIT ?`
      )
      .all(now, Math.max(1, limit)) as SyncJob[];
    for (const row of rows) {
      db.prepare("UPDATE openjiuwen_kb_sync_jobs SET status = 'syncing', updated_at_ms = ? WHERE id = ?").run(now, row.id);
      row.status = "syncing";
    }
    return rows;
  })();
}

export function finishSyncJob(input: {
  jobKey: string;
  status: JobStatus;
  attempts: number;
  error?: string | null;
  nextAttemptAtMs?: number;
  now?: number;
}): void {
  const now = input.now ?? Date.now();
  getSqliteClient()
    .prepare(
      "UPDATE openjiuwen_kb_sync_jobs SET status = ?, attempts = ?, last_error = ?, next_attempt_at_ms = ?, updated_at_ms = ? WHERE job_key = ?"
    )
    .run(input.status, input.attempts, input.error ?? null, input.nextAttemptAtMs ?? 0, now, input.jobKey);
}

export function getDocByKey(docKey: string): DocRow | null {
  ensureKbSchema();
  return (
    (getSqliteClient()
      .prepare(
        `SELECT id, doc_key AS docKey, source_type AS sourceType, quote_id AS quoteId, revision_no AS revisionNo,
                contract_id AS contractId, quote_no AS quoteNo, contract_no AS contractNo, title, customer_name AS customerName,
                customer_group_id AS customerGroupId, customer_alias AS customerAlias, status,
                amount_band_label AS amountBandLabel, amount_band_min_cents AS amountBandMinCents,
                amount_band_max_cents AS amountBandMaxCents, occurred_at_ms AS occurredAtMs, content_hash AS contentHash,
                body, embedding_model AS embeddingModel, chunk_count AS chunkCount, synced_at_ms AS syncedAtMs
           FROM openjiuwen_kb_docs WHERE doc_key = ?`
      )
      .get(docKey) as DocRow | undefined) ?? null
  );
}

/** 写入/覆盖一份文档及其切块向量（单事务，先删旧切块再写新切块）。 */
export function upsertDoc(input: {
  snapshot: RenderedSnapshot;
  chunks: string[];
  vectors: number[][];
  embeddingModel: string;
  now?: number;
}): { docId: number; chunkCount: number } {
  ensureKbSchema();
  const db = getSqliteClient();
  const now = input.now ?? Date.now();
  const { snapshot } = input;
  return db.transaction(() => {
    const existing = db
      .prepare("SELECT id FROM openjiuwen_kb_docs WHERE doc_key = ?")
      .get(snapshot.docKey) as { id: number } | undefined;
    let docId: number;
    if (existing) {
      docId = existing.id;
      db.prepare(
        `UPDATE openjiuwen_kb_docs SET
           source_type = ?, quote_id = ?, revision_no = ?, contract_id = ?, quote_no = ?, contract_no = ?,
           title = ?, customer_name = ?, customer_group_id = ?, customer_alias = ?, status = ?,
           amount_band_label = ?, amount_band_min_cents = ?, amount_band_max_cents = ?, occurred_at_ms = ?,
           content_hash = ?, body = ?, metadata_json = ?, embedding_model = ?, embedding_dim = ?, chunk_count = ?,
           synced_at_ms = ?, updated_at_ms = ?
         WHERE id = ?`
      ).run(
        snapshot.sourceType,
        snapshot.quoteId,
        snapshot.revisionNo,
        snapshot.contractId,
        snapshot.quoteNo,
        snapshot.contractNo,
        snapshot.title,
        snapshot.customerName,
        snapshot.customerGroupId,
        snapshot.customerAlias,
        snapshot.status,
        snapshot.amountBandLabel,
        snapshot.amountBandMinCents,
        snapshot.amountBandMaxCents,
        snapshot.occurredAtMs,
        snapshot.contentHash,
        snapshot.body,
        JSON.stringify(snapshot.metadata),
        input.embeddingModel,
        input.vectors[0]?.length ?? 0,
        input.chunks.length,
        now,
        now,
        docId
      );
      db.prepare("DELETE FROM openjiuwen_kb_chunks WHERE doc_id = ?").run(docId);
    } else {
      const inserted = db
        .prepare(
          `INSERT INTO openjiuwen_kb_docs
             (doc_key, source_type, quote_id, revision_no, contract_id, quote_no, contract_no, title, customer_name,
              customer_group_id, customer_alias, status, amount_band_label, amount_band_min_cents, amount_band_max_cents,
              occurred_at_ms, content_hash, body, metadata_json, embedding_model, embedding_dim, chunk_count,
              synced_at_ms, updated_at_ms)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          snapshot.docKey,
          snapshot.sourceType,
          snapshot.quoteId,
          snapshot.revisionNo,
          snapshot.contractId,
          snapshot.quoteNo,
          snapshot.contractNo,
          snapshot.title,
          snapshot.customerName,
          snapshot.customerGroupId,
          snapshot.customerAlias,
          snapshot.status,
          snapshot.amountBandLabel,
          snapshot.amountBandMinCents,
          snapshot.amountBandMaxCents,
          snapshot.occurredAtMs,
          snapshot.contentHash,
          snapshot.body,
          JSON.stringify(snapshot.metadata),
          input.embeddingModel,
          input.vectors[0]?.length ?? 0,
          input.chunks.length,
          now,
          now
        ).lastInsertRowid;
      docId = Number(inserted);
    }
    const insertChunk = db.prepare(
      `INSERT INTO openjiuwen_kb_chunks
         (doc_id, doc_key, chunk_index, text, embedding_json, embedding_norm, source_type, customer_group_id, customer_alias,
          quote_id, contract_id, status, amount_band_label, amount_band_min_cents, amount_band_max_cents, occurred_at_ms, created_at_ms)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    input.chunks.forEach((text, index) => {
      const vector = input.vectors[index]!;
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      insertChunk.run(
        docId,
        snapshot.docKey,
        index,
        text,
        JSON.stringify(vector.map(value => Number(value.toFixed(6)))),
        norm,
        snapshot.sourceType,
        snapshot.customerGroupId,
        snapshot.customerAlias,
        snapshot.quoteId,
        snapshot.contractId,
        snapshot.status,
        snapshot.amountBandLabel,
        snapshot.amountBandMinCents,
        snapshot.amountBandMaxCents,
        snapshot.occurredAtMs,
        now
      );
    });
    return { docId, chunkCount: input.chunks.length };
  })();
}

/**
 * 报价进入回收站后清掉它的「报价快照」（已删报价不外显是既有口径）。
 * 合同快照不删：合同有独立生命周期，报价软删后合同页仍可打开（allowDeleted 白名单），
 * 已签署合同属于仍然有效的业务凭证，不应从知识库消失。
 */
export function deleteQuoteRevisionDocs(quoteId: number): number {
  ensureKbSchema();
  const db = getSqliteClient();
  return db.transaction(() => {
    const docs = db
      .prepare("SELECT id FROM openjiuwen_kb_docs WHERE quote_id = ? AND source_type = 'quote_revision'")
      .all(quoteId) as Array<{ id: number }>;
    for (const doc of docs) db.prepare("DELETE FROM openjiuwen_kb_chunks WHERE doc_id = ?").run(doc.id);
    const removed = db
      .prepare("DELETE FROM openjiuwen_kb_docs WHERE quote_id = ? AND source_type = 'quote_revision'")
      .run(quoteId).changes;
    db.prepare("DELETE FROM openjiuwen_kb_sync_jobs WHERE quote_id = ? AND source_type = 'quote_revision'").run(quoteId);
    return removed;
  })();
}

function chunkRows(raw: unknown[]): ChunkRow[] {
  return (raw as Array<Record<string, unknown>>).map(row => ({
    id: row.id as number,
    docId: row.docId as number,
    docKey: row.docKey as string,
    chunkIndex: row.chunkIndex as number,
    text: row.text as string,
    embedding: JSON.parse(row.embeddingJson as string) as number[],
    embeddingNorm: row.embeddingNorm as number,
    sourceType: row.sourceType as string,
    customerGroupId: (row.customerGroupId as number | null) ?? null,
    customerAlias: row.customerAlias as string,
    quoteId: (row.quoteId as number | null) ?? null,
    contractId: (row.contractId as number | null) ?? null,
    status: row.status as string,
    amountBandLabel: row.amountBandLabel as string,
    amountBandMinCents: row.amountBandMinCents as number,
    amountBandMaxCents: row.amountBandMaxCents as number,
    occurredAtMs: row.occurredAtMs as number,
  }));
}

const CHUNK_SELECT = `SELECT id, doc_id AS docId, doc_key AS docKey, chunk_index AS chunkIndex, text,
   embedding_json AS embeddingJson, embedding_norm AS embeddingNorm, source_type AS sourceType,
   customer_group_id AS customerGroupId, customer_alias AS customerAlias, quote_id AS quoteId, contract_id AS contractId,
   status, amount_band_label AS amountBandLabel, amount_band_min_cents AS amountBandMinCents,
   amount_band_max_cents AS amountBandMaxCents, occurred_at_ms AS occurredAtMs`;

/**
 * 召回候选池：按 metadata 过滤后取全量切块（千级规模可接受）。
 * 过滤先于余弦，既省算力也避免跨客户串数据。
 */
export function listChunks(filter: {
  customerGroupId?: number | null;
  customerNameAlias?: string | null;
  excludeQuoteId?: number | null;
  sourceType?: string | null;
  sinceMs?: number | null;
  limit?: number;
}): ChunkRow[] {
  ensureKbSchema();
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (filter.customerGroupId != null) {
    conditions.push("customer_group_id = ?");
    params.push(filter.customerGroupId);
  }
  if (filter.customerNameAlias) {
    conditions.push("customer_alias = ?");
    params.push(filter.customerNameAlias);
  }
  if (filter.excludeQuoteId != null) {
    conditions.push("quote_id <> ?");
    params.push(filter.excludeQuoteId);
  }
  if (filter.sourceType) {
    conditions.push("source_type = ?");
    params.push(filter.sourceType);
  }
  if (filter.sinceMs != null) {
    conditions.push("occurred_at_ms >= ?");
    params.push(filter.sinceMs);
  }
  const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  const rows = getSqliteClient()
    .prepare(`${CHUNK_SELECT} FROM openjiuwen_kb_chunks${where} ORDER BY occurred_at_ms DESC LIMIT ?`)
    .all(...params, filter.limit ?? 5_000);
  return chunkRows(rows);
}

/** 关键词兜底检索（向量服务不可用时用，仅在脱敏后的正文里匹配）。 */
export function keywordSearchChunks(tokens: string[], filter: { customerGroupId?: number | null; excludeQuoteId?: number | null; limit?: number }): ChunkRow[] {
  ensureKbSchema();
  const cleaned = tokens.map(token => token.trim()).filter(token => token.length >= 2).slice(0, 6);
  if (!cleaned.length) return [];
  const clauses = cleaned.map(() => "text LIKE ?");
  const params: Array<string | number> = cleaned.map(token => `%${token.replace(/[%_]/g, "")}%`);
  const conditions: string[] = [`(${clauses.join(" OR ")})`];
  if (filter.customerGroupId != null) {
    conditions.push("customer_group_id = ?");
    params.push(filter.customerGroupId);
  }
  if (filter.excludeQuoteId != null) {
    conditions.push("quote_id <> ?");
    params.push(filter.excludeQuoteId);
  }
  const rows = getSqliteClient()
    .prepare(`${CHUNK_SELECT} FROM openjiuwen_kb_chunks WHERE ${conditions.join(" AND ")} ORDER BY occurred_at_ms DESC LIMIT ?`)
    .all(...params, filter.limit ?? 40);
  return chunkRows(rows);
}

export function listCustomerDocs(input: {
  customerGroupId?: number | null;
  customerAlias?: string | null;
  excludeQuoteId?: number | null;
  limit?: number;
}): DocRow[] {
  ensureKbSchema();
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (input.customerGroupId != null) {
    conditions.push("customer_group_id = ?");
    params.push(input.customerGroupId);
  }
  if (input.customerAlias) {
    conditions.push("customer_alias = ?");
    params.push(input.customerAlias);
  }
  if (input.excludeQuoteId != null) {
    conditions.push("quote_id <> ?");
    params.push(input.excludeQuoteId);
  }
  const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  return getSqliteClient()
    .prepare(
      `SELECT id, doc_key AS docKey, source_type AS sourceType, quote_id AS quoteId, revision_no AS revisionNo,
              contract_id AS contractId, quote_no AS quoteNo, contract_no AS contractNo, title, customer_name AS customerName,
              customer_group_id AS customerGroupId, customer_alias AS customerAlias, status,
              amount_band_label AS amountBandLabel, amount_band_min_cents AS amountBandMinCents,
              amount_band_max_cents AS amountBandMaxCents, occurred_at_ms AS occurredAtMs, content_hash AS contentHash,
              body, embedding_model AS embeddingModel, chunk_count AS chunkCount, synced_at_ms AS syncedAtMs
         FROM openjiuwen_kb_docs${where} ORDER BY occurred_at_ms DESC LIMIT ?`
    )
    .all(...params, input.limit ?? 10) as DocRow[];
}

export function kbStats() {
  ensureKbSchema();
  const db = getSqliteClient();
  const docs = db.prepare("SELECT COUNT(*) AS c FROM openjiuwen_kb_docs").get() as { c: number };
  const chunks = db.prepare("SELECT COUNT(*) AS c FROM openjiuwen_kb_chunks").get() as { c: number };
  const jobs = db
    .prepare("SELECT status, COUNT(*) AS c FROM openjiuwen_kb_sync_jobs GROUP BY status")
    .all() as Array<{ status: string; c: number }>;
  const lastSync = db.prepare("SELECT MAX(synced_at_ms) AS at FROM openjiuwen_kb_docs").get() as { at: number | null };
  const lastFailure = db
    .prepare("SELECT MAX(updated_at_ms) AS at FROM openjiuwen_kb_sync_jobs WHERE status = 'failed'")
    .get() as { at: number | null };
  const state = db.prepare("SELECT key, value, updated_at_ms AS updatedAtMs FROM openjiuwen_kb_sync_state").all() as Array<{ key: string; value: string; updatedAtMs: number }>;
  return {
    docs: docs.c,
    chunks: chunks.c,
    jobs: jobs.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.status]: row.c }), {}),
    lastSyncedAtMs: lastSync.at,
    lastFailedAtMs: lastFailure.at,
    state: state.map(row => ({ key: row.key, value: row.value, updatedAtMs: row.updatedAtMs })),
  };
}
