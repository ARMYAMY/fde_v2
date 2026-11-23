/**
 * 记忆沉淀任务队列：入队幂等、领取单飞、失败退避（30s→30min）、手动重试。
 * 队列只存引用与状态，记忆正文在提交前由 openjiuwenMemoryEntry 从权威业务数据生成。
 */
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenMemory } from "../../db/openjiuwen-memory-schema";

export type MemoryJob = {
  id: number;
  jobKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  revisionNo: number | null;
  triggerStatus: string;
  status: "pending" | "submitting" | "submitted" | "failed";
  attempts: number;
  lastError: string | null;
  nextAttemptAtMs: number;
  memoryRepositoryId: string | null;
  memoryAgentShortCode: string | null;
  requestId: string | null;
  responseBrief: string | null;
  createdAtMs: number;
  updatedAtMs: number;
};

function client() {
  const sqlite = getSqliteClient();
  migrateOpenJiuwenMemory(sqlite);
  return sqlite;
}

const JOB_SELECT = `SELECT id, job_key AS jobKey, source_type AS sourceType, quote_id AS quoteId, contract_id AS contractId,
  revision_no AS revisionNo, trigger_status AS triggerStatus, status, attempts, last_error AS lastError,
  next_attempt_at_ms AS nextAttemptAtMs, memory_repository_id AS memoryRepositoryId,
  memory_agent_short_code AS memoryAgentShortCode, request_id AS requestId, response_brief AS responseBrief,
  created_at_ms AS createdAtMs, updated_at_ms AS updatedAtMs FROM openjiuwen_memory_jobs`;

export function enqueueMemoryJob(input: {
  sourceType: "quote" | "contract";
  quoteId?: number | null;
  contractId?: number | null;
  revisionNo?: number | null;
  status: string;
  now?: number;
}): void {
  const now = input.now ?? Date.now();
  const key = input.sourceType === "quote"
    ? `quote:${input.quoteId}:${input.revisionNo ?? 0}:${input.status}`
    : `contract:${input.contractId}:${input.status}`;
  client()
    .prepare(
      `INSERT OR IGNORE INTO openjiuwen_memory_jobs
        (job_key, source_type, quote_id, contract_id, revision_no, trigger_status, status, attempts, next_attempt_at_ms, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?)`
    )
    .run(key, input.sourceType, input.quoteId ?? null, input.contractId ?? null, input.revisionNo ?? null, input.status, now, now);
}

export function listMemoryJobs(limit = 10): MemoryJob[] {
  return client()
    .prepare(`${JOB_SELECT} ORDER BY id DESC LIMIT ?`)
    .all(Math.max(1, Math.min(50, limit))) as MemoryJob[];
}

/** 领取待处理任务；先回收 5 分钟前卡在 submitting 的任务，避免进程重启后永久卡住。 */
export function claimMemoryJobs(limit = 3, now = Date.now()): MemoryJob[] {
  const db = client();
  db.prepare(
    "UPDATE openjiuwen_memory_jobs SET status = 'pending', updated_at_ms = ? WHERE status = 'submitting' AND updated_at_ms < ?"
  ).run(now, now - 5 * 60_000);
  return db.transaction(() => {
    const rows = db
      .prepare(`${JOB_SELECT} WHERE status IN ('pending','failed') AND next_attempt_at_ms <= ? ORDER BY id ASC LIMIT ?`)
      .all(now, Math.max(1, Math.min(10, limit))) as MemoryJob[];
    for (const row of rows) {
      db.prepare("UPDATE openjiuwen_memory_jobs SET status = 'submitting', updated_at_ms = ? WHERE id = ?").run(now, row.id);
    }
    return rows.map(row => ({ ...row, status: "submitting" as const }));
  })();
}

export function markSubmitted(id: number, input: { requestId: string | null; responseBrief: string | null; now?: number }): void {
  const now = input.now ?? Date.now();
  client()
    .prepare(
      "UPDATE openjiuwen_memory_jobs SET status = 'submitted', request_id = ?, response_brief = ?, last_error = NULL, updated_at_ms = ? WHERE id = ?"
    )
    .run(input.requestId, input.responseBrief, now, id);
}

/** 失败退避：30s 起指数增长，封顶 30 分钟。 */
export function markFailed(id: number, error: string, now = Date.now()): void {
  const db = client();
  const row = db.prepare("SELECT attempts FROM openjiuwen_memory_jobs WHERE id = ?").get(id) as { attempts: number } | undefined;
  const attempts = (row?.attempts ?? 0) + 1;
  const delay = Math.min(30_000 * 2 ** Math.min(attempts - 1, 6), 30 * 60_000);
  db.prepare(
    "UPDATE openjiuwen_memory_jobs SET status = 'failed', attempts = ?, last_error = ?, next_attempt_at_ms = ?, updated_at_ms = ? WHERE id = ?"
  ).run(attempts, error.slice(0, 300), now + delay, now, id);
}

/** 手动重试：清空错误并立即回到待处理。 */
export function retryMemoryJob(id: number, now = Date.now()): boolean {
  const changed = client()
    .prepare(
      "UPDATE openjiuwen_memory_jobs SET status = 'pending', next_attempt_at_ms = 0, last_error = NULL, updated_at_ms = ? WHERE id = ? AND status IN ('failed','submitted')"
    )
    .run(now, id).changes;
  return changed === 1;
}
