/**
 * openJiuwen 知识库同步 worker（层① 写入沉淀）。
 *
 * 增量抓手（合同报价数据流梳理 §4）：
 * - `quote_events` 自增 id 水位为主：命中 status_changed 到 sent/accepted/rejected/expired
 *   （审批通过后由销售单独记录 sent）→ 快照该修订；
 * - `quote_contracts.updated_at` 秒级水位轮询补合同（合同状态不写 quote_events，
 *   这是唯一的事件源空洞）；
 * - 幂等：文档键 + 脱敏正文 contentHash 双保险，内容未变不重复调用向量接口。
 *
 * 失败可见：任务表带 status（pending/syncing/synced/skipped/failed）、attempts、
 * last_error 与指数退避的 next_attempt_at_ms。
 */
import { getSqliteClient } from "../queries/connection";
import { appLifecycle } from "../core/runtime/lifecycle";
import type { QuoteBreakdown, QuoteConfig, QuotePresentation } from "@contracts/quote";
import {
  chunkSnapshotBody,
  renderQuoteContractSnapshot,
  renderQuoteRevisionSnapshot,
  type RenderedSnapshot,
} from "./openjiuwenKbSanitizer";
import {
  claimSyncJobs,
  deleteQuoteRevisionDocs,
  enqueueSyncJob,
  finishSyncJob,
  getDocByKey,
  getSyncState,
  kbStats,
  setSyncState,
  upsertDoc,
  type SyncJob,
} from "./openjiuwenKbStore";
import { embedTexts, RetrievalError } from "../integrations/sensetimeRetrieval";

export const QUOTE_EVENT_WATERMARK = "quote_events_id";
export const CONTRACT_WATERMARK = "quote_contracts_updated_at";

/** 关键节点：对外承诺发出后的状态，才值得沉淀成可检索的历史报价。 */
export const RELEVANT_QUOTE_STATUSES = ["sent", "accepted", "rejected", "expired", "archived"] as const;
export const RELEVANT_CONTRACT_STATUSES = ["finalized", "signed", "void"] as const;

const DISCOVERY_PAGE = 200;
const BOOTSTRAP_LIMIT = 300;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;

export type SyncRunResult = {
  discovered: number;
  processed: number;
  synced: number;
  skipped: number;
  failed: number;
  errors: Array<{ jobKey: string; message: string }>;
};

function seconds(date: Date | number | null | undefined): number | null {
  if (date == null) return null;
  const value = typeof date === "number" ? date : date.getTime() / 1000;
  return Number.isFinite(value) ? Math.floor(value) : null;
}

function backoffMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

function errorBrief(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // 上游报错可能夹带响应体；只留一句可定位的摘要，不落凭据。
  return message.replace(/\s+/g, " ").slice(0, 200);
}

type QuoteRow = {
  id: number;
  quoteNo: string;
  title: string;
  customerName: string;
  customerGroupId: number | null;
  status: string;
  currency: string;
  presentationJson: string | null;
  currentRevisionNo: number;
  deletedAt: number | null;
  updatedAt: number | null;
};

type RevisionRow = {
  quoteId: number;
  revisionNo: number;
  inputJson: string;
  breakdownJson: string;
  totalCents: number;
  contentHash: string;
  changeNote: string | null;
  createdAt: number | null;
};

type ContractRow = {
  id: number;
  contractNo: string;
  quoteId: number;
  quoteNo: string;
  revisionNo: number;
  title: string;
  customerName: string;
  customerGroupId: number | null;
  status: string;
  statusNote: string | null;
  updatedAt: number;
};

function loadQuote(quoteId: number): QuoteRow | null {
  return (
    (getSqliteClient()
      .prepare(
        `SELECT id, quote_no AS quoteNo, title, customer_name AS customerName, customer_group_id AS customerGroupId,
                status, currency, presentation_json AS presentationJson, current_revision_no AS currentRevisionNo,
                deleted_at AS deletedAt, updated_at AS updatedAt
           FROM quotes WHERE id = ?`
      )
      .get(quoteId) as QuoteRow | undefined) ?? null
  );
}

function loadRevision(quoteId: number, revisionNo: number): RevisionRow | null {
  return (
    (getSqliteClient()
      .prepare(
        `SELECT quote_id AS quoteId, revision_no AS revisionNo, input_json AS inputJson, breakdown_json AS breakdownJson,
                total_cents AS totalCents, content_hash AS contentHash, change_note AS changeNote, created_at AS createdAt
           FROM quote_revisions WHERE quote_id = ? AND revision_no = ?`
      )
      .get(quoteId, revisionNo) as RevisionRow | undefined) ?? null
  );
}

function loadContract(contractId: number): ContractRow | null {
  return (
    (getSqliteClient()
      .prepare(
        `SELECT id, contract_no AS contractNo, quote_id AS quoteId, quote_no AS quoteNo, revision_no AS revisionNo, title,
                customer_name AS customerName, customer_group_id AS customerGroupId, status, status_note AS statusNote, updated_at AS updatedAt
           FROM quote_contracts WHERE id = ?`
      )
      .get(contractId) as ContractRow | undefined) ?? null
  );
}

/** 报价快照：取指定修订；缺失时回落到当前修订（避免事件与修订号错位导致空任务）。 */
function snapshotOfQuoteRevision(quoteId: number, revisionNo: number | null): { snapshot: RenderedSnapshot | null; reason?: string } {
  const quote = loadQuote(quoteId);
  if (!quote) return { snapshot: null, reason: "quote_missing" };
  // 报价进回收站：报价快照不再外显（合同快照另论）。
  if (quote.deletedAt != null) return { snapshot: null, reason: "quote_deleted" };
  const target = revisionNo ?? quote.currentRevisionNo;
  const revision = loadRevision(quoteId, target) ?? loadRevision(quoteId, quote.currentRevisionNo);
  if (!revision) return { snapshot: null, reason: "revision_missing" };
  return {
    snapshot: renderQuoteRevisionSnapshot({
      kind: "quote_revision",
      quote: {
        id: quote.id,
        quoteNo: quote.quoteNo,
        title: quote.title,
        customerName: quote.customerName,
        customerGroupId: quote.customerGroupId,
        status: quote.status,
        currency: quote.currency,
        presentationJson: quote.presentationJson ? (JSON.parse(quote.presentationJson) as QuotePresentation) : null,
        updatedAt: quote.updatedAt ? new Date(quote.updatedAt * 1000) : null,
      },
      revision: {
        revisionNo: revision.revisionNo,
        changeNote: revision.changeNote,
        inputJson: JSON.parse(revision.inputJson) as QuoteConfig,
        breakdownJson: JSON.parse(revision.breakdownJson) as QuoteBreakdown,
        totalCents: revision.totalCents,
        contentHash: revision.contentHash,
        createdAt: revision.createdAt ? new Date(revision.createdAt * 1000) : null,
      },
    }),
  };
}

function snapshotOfContract(contractId: number): { snapshot: RenderedSnapshot | null; reason?: string } {
  const contract = loadContract(contractId);
  if (!contract) return { snapshot: null, reason: "contract_missing" };
  const quote = loadQuote(contract.quoteId);
  if (!quote) return { snapshot: null, reason: "quote_missing" };
  // 合同不随报价软删消失：合同页在报价删除后仍可打开，签署凭证不应从知识库退场。
  const revision = loadRevision(contract.quoteId, contract.revisionNo) ?? loadRevision(contract.quoteId, quote.currentRevisionNo);
  return {
    snapshot: renderQuoteContractSnapshot({
      kind: "quote_contract",
      contract: {
        id: contract.id,
        contractNo: contract.contractNo,
        quoteId: contract.quoteId,
        quoteNo: contract.quoteNo,
        revisionNo: contract.revisionNo,
        title: contract.title,
        customerName: contract.customerName,
        customerGroupId: contract.customerGroupId,
        status: contract.status,
        statusNote: contract.statusNote,
        updatedAt: new Date(contract.updatedAt * 1000),
      },
      // 合同不存金额：金额档从报价修订派生（数据流梳理 §1.3）。
      amountCents: revision?.totalCents ?? null,
    }),
  };
}

/** 首次运行回填：按现状把关键状态的报价/合同各入一次队，避免只同步「之后发生的事」。 */
function bootstrap(now: number): number {
  const db = getSqliteClient();
  let discovered = 0;
  if (getSyncState(QUOTE_EVENT_WATERMARK) === null) {
    const rows = db
      .prepare(
        `SELECT id, current_revision_no AS revisionNo FROM quotes
          WHERE deleted_at IS NULL AND status IN (${RELEVANT_QUOTE_STATUSES.map(() => "?").join(",")})
          ORDER BY updated_at DESC LIMIT ?`
      )
      .all(...RELEVANT_QUOTE_STATUSES, BOOTSTRAP_LIMIT) as Array<{ id: number; revisionNo: number }>;
    for (const row of rows) {
      enqueueSyncJob({ jobKey: `quote_revision:${row.id}:${row.revisionNo}`, sourceType: "quote_revision", quoteId: row.id, revisionNo: row.revisionNo, now });
      discovered++;
    }
    const maxEvent = db.prepare("SELECT MAX(id) AS id FROM quote_events").get() as { id: number | null };
    setSyncState(QUOTE_EVENT_WATERMARK, String(maxEvent.id ?? 0), now);
  }
  if (getSyncState(CONTRACT_WATERMARK) === null) {
    const rows = db
      .prepare(
        `SELECT id, updated_at AS updatedAt FROM quote_contracts
          WHERE status IN (${RELEVANT_CONTRACT_STATUSES.map(() => "?").join(",")})
          ORDER BY updated_at DESC LIMIT ?`
      )
      .all(...RELEVANT_CONTRACT_STATUSES, BOOTSTRAP_LIMIT) as Array<{ id: number; updatedAt: number }>;
    for (const row of rows) {
      enqueueSyncJob({ jobKey: `quote_contract:${row.id}`, sourceType: "quote_contract", contractId: row.id, now });
      discovered++;
    }
    const maxUpdated = db.prepare("SELECT MAX(updated_at) AS at FROM quote_contracts").get() as { at: number | null };
    setSyncState(CONTRACT_WATERMARK, String(maxUpdated.at ?? 0), now);
  }
  return discovered;
}

/** 事件水位增量：报价关键节点 + 回收站可见性。 */
function discoverQuoteEvents(now: number): number {
  const db = getSqliteClient();
  const watermarkRaw = getSyncState(QUOTE_EVENT_WATERMARK);
  if (watermarkRaw === null) return 0;
  let watermark = Number.parseInt(watermarkRaw, 10);
  if (!Number.isFinite(watermark)) watermark = 0;
  let discovered = 0;
  while (true) {
    const rows = db
      .prepare(
        `SELECT id, quote_id AS quoteId, revision_no AS revisionNo, event_type AS eventType, metadata_json AS metadataJson
           FROM quote_events WHERE id > ? ORDER BY id ASC LIMIT ?`
      )
      .all(watermark, DISCOVERY_PAGE) as Array<{
      id: number;
      quoteId: number;
      revisionNo: number | null;
      eventType: string;
      metadataJson: string | null;
    }>;
    if (!rows.length) break;
    for (const row of rows) {
      watermark = row.id;
      const metadata = row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, unknown>) : {};
      if (row.eventType === "deleted") {
        deleteQuoteRevisionDocs(row.quoteId);
        continue;
      }
      if (row.eventType === "restored") {
        const quote = loadQuote(row.quoteId);
        if (quote && quote.deletedAt == null) {
          enqueueSyncJob({ jobKey: `quote_revision:${row.quoteId}:${quote.currentRevisionNo}`, sourceType: "quote_revision", quoteId: row.quoteId, revisionNo: quote.currentRevisionNo, now });
          discovered++;
        }
        continue;
      }
      if (row.eventType !== "status_changed") continue;
      const to = typeof metadata.to === "string" ? metadata.to : "";
      if (!(RELEVANT_QUOTE_STATUSES as readonly string[]).includes(to)) continue;
      const quote = loadQuote(row.quoteId);
      if (!quote || quote.deletedAt != null) continue;
      const revisionNo = row.revisionNo ?? quote.currentRevisionNo;
      enqueueSyncJob({ jobKey: `quote_revision:${row.quoteId}:${revisionNo}`, sourceType: "quote_revision", quoteId: row.quoteId, revisionNo, now });
      discovered++;
    }
    setSyncState(QUOTE_EVENT_WATERMARK, String(watermark), now);
    if (rows.length < DISCOVERY_PAGE) break;
  }
  return discovered;
}

/** 合同水位增量：合同状态不写事件，只能轮询 updated_at。 */
function discoverContracts(now: number): number {
  const db = getSqliteClient();
  const watermarkRaw = getSyncState(CONTRACT_WATERMARK);
  if (watermarkRaw === null) return 0;
  let watermark = Number.parseInt(watermarkRaw, 10);
  if (!Number.isFinite(watermark)) watermark = 0;
  let discovered = 0;
  while (true) {
    const rows = db
      .prepare(
        `SELECT id, updated_at AS updatedAt FROM quote_contracts
          WHERE updated_at > ? AND status IN (${RELEVANT_CONTRACT_STATUSES.map(() => "?").join(",")})
          ORDER BY updated_at ASC, id ASC LIMIT ?`
      )
      .all(watermark, ...RELEVANT_CONTRACT_STATUSES, DISCOVERY_PAGE) as Array<{ id: number; updatedAt: number }>;
    if (!rows.length) break;
    for (const row of rows) {
      watermark = Math.max(watermark, row.updatedAt);
      enqueueSyncJob({ jobKey: `quote_contract:${row.id}`, sourceType: "quote_contract", contractId: row.id, now });
      discovered++;
    }
    setSyncState(CONTRACT_WATERMARK, String(watermark), now);
    if (rows.length < DISCOVERY_PAGE) break;
  }
  return discovered;
}

async function processJob(job: SyncJob, now: number, signal?: AbortSignal): Promise<"synced" | "skipped" | "failed"> {
  const resolved =
    job.sourceType === "quote_revision"
      ? snapshotOfQuoteRevision(job.quoteId ?? 0, job.revisionNo)
      : snapshotOfContract(job.contractId ?? 0);
  if (!resolved.snapshot) {
    // 数据已不存在或报价已进回收站：既有的「已删不外显」口径。
    if (resolved.reason === "quote_deleted") deleteQuoteRevisionDocs(job.quoteId ?? 0);
    finishSyncJob({ jobKey: job.jobKey, status: "skipped", attempts: job.attempts, error: resolved.reason ?? null, nextAttemptAtMs: 0, now });
    return "skipped";
  }
  const snapshot = resolved.snapshot;
  const existing = getDocByKey(snapshot.docKey);
  if (existing && existing.contentHash === snapshot.contentHash && existing.chunkCount > 0) {
    // 幂等：内容没变（只是状态事件重跑）→ 不重复花向量额度。
    finishSyncJob({ jobKey: job.jobKey, status: "synced", attempts: job.attempts, error: null, nextAttemptAtMs: 0, now });
    return "synced";
  }
  const chunks = chunkSnapshotBody(snapshot.body);
  const embedded = await embedTexts(chunks, { signal });
  const vectors = embedded.vectors;
  if (vectors.some(vector => vector == null)) throw new RetrievalError("存在空切块向量", "invalid");
  upsertDoc({ snapshot, chunks, vectors: vectors as number[][], embeddingModel: embedded.model, now });
  finishSyncJob({ jobKey: job.jobKey, status: "synced", attempts: job.attempts, error: null, nextAttemptAtMs: 0, now });
  return "synced";
}

/**
 * 执行一次同步：发现 → 领任务 → 逐个入向量库。
 * 单次批量上限控制额度消耗；失败任务按指数退避重排，不阻塞后续任务。
 */
export function runOpenjiuwenKbSync(
  opts: { batch?: number; signal?: AbortSignal; bootstrap?: boolean } = {}
): Promise<SyncRunResult> {
  // Own the real batch, not its HTTP connection or Response. This covers the
  // admin entry point even after its browser disconnects, plus scheduled runs.
  // Existing caller cancellation is preserved; accepted manual work drains
  // within the common deadline rather than being abandoned with its socket.
  return appLifecycle.track(() => runSyncBatch(opts));
}

async function runSyncBatch(opts: { batch?: number; signal?: AbortSignal; bootstrap?: boolean }): Promise<SyncRunResult> {
  const now = Date.now();
  const result: SyncRunResult = { discovered: 0, processed: 0, synced: 0, skipped: 0, failed: 0, errors: [] };
  if (opts.bootstrap !== false) result.discovered += bootstrap(now);
  result.discovered += discoverQuoteEvents(now);
  result.discovered += discoverContracts(now);

  const jobs = claimSyncJobs(opts.batch ?? 10, Date.now());
  for (const job of jobs) {
    if (opts.signal?.aborted) {
      // 未处理的任务退回 pending，下一轮继续（不做半途写入）。
      finishSyncJob({ jobKey: job.jobKey, status: "pending", attempts: job.attempts, error: null, nextAttemptAtMs: 0 });
      continue;
    }
    result.processed++;
    try {
      const outcome = await processJob(job, Date.now(), opts.signal);
      if (outcome === "synced") result.synced++;
      else if (outcome === "skipped") result.skipped++;
    } catch (error) {
      const attempts = job.attempts + 1;
      const brief = errorBrief(error);
      finishSyncJob({
        jobKey: job.jobKey,
        status: "failed",
        attempts,
        error: brief,
        nextAttemptAtMs: Date.now() + backoffMs(attempts),
      });
      result.failed++;
      result.errors.push({ jobKey: job.jobKey, message: brief });
    }
  }
  return result;
}

/** 管理页只读状态：文档/切块数量、最近同步、失败计数、水位。 */
export function kbSyncStatus() {
  const stats = kbStats();
  const jobs = stats.jobs;
  return {
    docs: stats.docs,
    chunks: stats.chunks,
    pendingJobs: (jobs.pending ?? 0) + (jobs.syncing ?? 0),
    failedJobs: jobs.failed ?? 0,
    skippedJobs: jobs.skipped ?? 0,
    syncedJobs: jobs.synced ?? 0,
    lastSyncedAtMs: stats.lastSyncedAtMs,
    lastFailedAtMs: stats.lastFailedAtMs,
    watermarks: stats.state.map(row => ({ key: row.key, value: row.value, updatedAtMs: row.updatedAtMs })),
  };
}

export type { SyncJob } from "./openjiuwenKbStore";
export { seconds };
