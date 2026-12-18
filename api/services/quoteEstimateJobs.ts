import { TRPCError } from "@trpc/server";
import { createHash } from "node:crypto";
import type { QuoteAiTaskKind } from "@contracts/quoteAiTask";
import { getSqliteClient } from "../queries/connection";
import { withAiActor, withAiLane } from "./aiResources";
import { withAiTaskProgress } from "./aiTaskProgress";
import { claimOrYieldOnBusy } from "./sqliteContention";
import { estimateBuilderWithAi } from "./quoteBuilderEstimateService";
import { BUILDER_CLARIFICATION_MESSAGE, builderClarificationQuestions } from "./quoteEstimateClarification";
import { sanitizeCopilotWarnings } from "./copilotWarnings";
import { AgentFallbackChoiceRequired, withAgentFallbackMode } from "./agentFallbackChoice";
import { auditOpenJiuwenFallbackOutcome } from "../integrations/openjiuwen";
import { BuilderEstimateInputSchema, BuilderEstimateResultSchema, type BuilderEstimateInput } from "@contracts/quoteBuilderEstimate";
import { appLifecycle } from "../core/runtime/lifecycle";

type Job = { task_kind: QuoteAiTaskKind | null; lane: "fast" | "slow"; started_at: number | null; first_token_at: number | null; finished_at: number | null; partial_json: string | null; progress_text: string; stage: string | null; user_id: number; request_id: string; input_json: string; status: "queued" | "running" | "awaiting_fallback" | "succeeded" | "failed" | "cancelled"; fallback_until: number | null; result_json: string | null; error: string | null; clarification_questions: string | null; created_at: number; updated_at: number; attempt: number };
// A single runtime registry survives Vite module reloads; durable ownership remains in SQLite.
const runtime = globalThis as typeof globalThis & { __quoteEstimateRuns?: Map<string, AbortController> };
const runs = runtime.__quoteEstimateRuns ??= new Map();
const keyOf = (userId: number, requestId: string) => `${userId}:${requestId}`;
type TaskEnvelope = { taskKind: QuoteAiTaskKind; scope: string; payload: unknown; fingerprint: string };
function isFocusedReview(task: TaskEnvelope | null) {
  return task?.taskKind === "contractReview" && Boolean((task.payload as { focus?: unknown } | null)?.focus);
}
function envelope(input: string): TaskEnvelope | null {
  const parsed = JSON.parse(input) as Partial<TaskEnvelope>;
  return parsed.taskKind ? parsed as TaskEnvelope : null;
}
const initialized = new WeakMap<ReturnType<typeof getSqliteClient>, number>();
const lastCleanup = new WeakMap<ReturnType<typeof getSqliteClient>, number>();
const retentionMs = 7 * 86400_000;
const staleMessage = "后台服务曾中断，输入已保留，请重试";
const fallbackExpired = "智能体响应超时，未选择切换。输入和已有结果已保留。";
const fallbackWindowMs = 30_000;
type ExpiredChoice = { fallback_agent_request_id: string | null };
const retainInput = "CASE WHEN task_kind='recognize' THEN json_remove(input_json,'$.payload.dataBase64') ELSE input_json END";
let drainScheduled = false;
let drainTimer: ReturnType<typeof setTimeout> | undefined;
let workerTimer: ReturnType<typeof setInterval> | undefined;
appLifecycle.onStop("quote-estimate", () => {
  clearTimeout(drainTimer);
  clearInterval(workerTimer);
});

function dbOf() {
  const db = getSqliteClient();
  const version = db.pragma("schema_version", { simple: true }) as number;
  if (initialized.get(db) === version) return db;
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS quote_estimate_jobs (
      user_id INTEGER NOT NULL, request_id TEXT NOT NULL, input_json TEXT NOT NULL,
      status TEXT NOT NULL, result_json TEXT, error TEXT, clarification_questions TEXT, attempt INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, request_id)
    ); CREATE INDEX IF NOT EXISTS idx_quote_estimate_jobs_active ON quote_estimate_jobs(status, updated_at);`);
    const additions: Record<string, string> = { lane: "TEXT NOT NULL DEFAULT 'slow'", started_at: "INTEGER", first_token_at: "INTEGER", finished_at: "INTEGER", partial_json: "TEXT", progress_text: "TEXT NOT NULL DEFAULT ''", stage: "TEXT", task_kind: "TEXT", task_scope: "TEXT", attachment_name: "TEXT", clarification_questions: "TEXT", fallback_until: "INTEGER", fallback_model: "INTEGER NOT NULL DEFAULT 0", fallback_agent_request_id: "TEXT" };
    const columns = new Set((db.prepare("PRAGMA table_info(quote_estimate_jobs)").all() as Array<{ name: string }>).map(column => column.name));
    for (const [name, type] of Object.entries(additions)) if (!columns.has(name)) db.exec(`ALTER TABLE quote_estimate_jobs ADD COLUMN ${name} ${type}`);
    if (!columns.has("task_kind")) db.exec(`UPDATE quote_estimate_jobs SET
      task_kind=json_extract(input_json,'$.taskKind'), task_scope=json_extract(input_json,'$.scope'),
      attachment_name=CASE WHEN json_extract(input_json,'$.taskKind')='recognize' THEN json_extract(input_json,'$.payload.fileName') END,
      lane=CASE WHEN json_extract(input_json,'$.taskKind') IN ('rewrite','copilot','parseRequirement') THEN 'fast' ELSE lane END;
      UPDATE quote_estimate_jobs SET input_json=${retainInput} WHERE status NOT IN ('queued','running') AND task_kind='recognize';`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_quote_jobs_scope ON quote_estimate_jobs(user_id, task_scope, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_quote_jobs_lane_queue ON quote_estimate_jobs(status, lane, created_at);
      CREATE INDEX IF NOT EXISTS idx_quote_jobs_retention ON quote_estimate_jobs(updated_at) WHERE status NOT IN ('queued','running');`);
  }).immediate();
  initialized.set(db, db.pragma("schema_version", { simple: true }) as number);
  return db;
}

const statusFields = `user_id,request_id,status,result_json,error,attempt,created_at,updated_at,lane,started_at,first_token_at,finished_at,partial_json,progress_text,stage,task_kind,clarification_questions,fallback_until,
  CASE WHEN task_kind='recognize' THEN json_object('taskKind',task_kind,'scope',task_scope,'payload',json_object('fileName',attachment_name))
    WHEN task_kind IS NOT NULL THEN input_json ELSE '{}' END AS input_json`;

function find(userId: number, requestId: string, expectTask?: boolean): Job {
  const db = dbOf();
  const row = db.prepare(`SELECT ${statusFields} FROM quote_estimate_jobs WHERE user_id=? AND request_id=?
    AND (status IN ('queued','running') OR updated_at >= ?)`).get(userId, requestId, Date.now() - retentionMs) as Job | undefined;
  if (!row || (expectTask !== undefined && Boolean(row.task_kind) !== expectTask)) throw new TRPCError({ code: "NOT_FOUND", message: "估算任务不存在或已过期，请重新估算" });
  if (row.status === "awaiting_fallback" && row.fallback_until !== null && row.fallback_until <= Date.now()) {
    const now = Date.now();
    const expired = db.prepare("UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?, fallback_until=NULL WHERE user_id=? AND request_id=? AND status='awaiting_fallback' AND fallback_until<=? RETURNING fallback_agent_request_id")
      .get(fallbackExpired, now, now, userId, requestId, now) as ExpiredChoice | undefined;
    auditOpenJiuwenFallbackOutcome(expired?.fallback_agent_request_id ?? undefined, "choice_expired");
    return find(userId, requestId, expectTask);
  }
  // 本进程仍有活跃 worker 时不要按“stale”误判：事件循环短暂阻塞会让 updated_at 过期。
  if (row.status === "running" && row.updated_at < Date.now() - 60_000 && !runs.has(keyOf(userId, requestId))) {
    const now = Date.now();
    const changed = db.prepare(`UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?, input_json=${retainInput}
      WHERE user_id=? AND request_id=? AND status='running' AND updated_at < ?`).run(staleMessage, now, now, userId, requestId, now - 60_000);
    scheduleDrain();
    if (changed.changes) return { ...row, status: "failed", error: staleMessage, finished_at: now, updated_at: now };
    return find(userId, requestId, expectTask);
  }
  return row;
}
function timing(job: Job) {
  return { lane: job.lane, queueMs: job.started_at == null ? null : job.started_at - job.created_at, firstTokenMs: job.started_at == null || job.first_token_at == null ? null : job.first_token_at - job.started_at, totalMs: job.finished_at == null ? null : job.finished_at - job.created_at };
}
/** 新版把追问单独存列；旧版失败任务把追问拼在 error 里，继续草稿时按同一分隔符还原。 */
function clarificationOf(job: Job): string[] {
  if (job.clarification_questions) {
    try {
      const parsed = JSON.parse(job.clarification_questions) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 8);
    } catch {
      // 保留旧文案兜底。
    }
  }
  const legacyPrefix = `${BUILDER_CLARIFICATION_MESSAGE}：`;
  if (!job.error?.startsWith(legacyPrefix)) return [];
  return job.error.slice(legacyPrefix.length).split("；").map(question => question.trim()).filter(Boolean).slice(0, 8);
}
function view(job: Job) {
  return { requestId: job.request_id, status: job.status, attempt: job.attempt, createdAt: job.created_at, error: job.error, fallbackUntil: job.fallback_until,
    questions: clarificationOf(job),
    timing: timing(job), result: job.result_json ? BuilderEstimateResultSchema.parse(JSON.parse(job.result_json)) : null };
}
function taskView(job: Job) {
  const task = envelope(job.input_json);
  if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "AI 任务不存在" });
  return { requestId: job.request_id, kind: task.taskKind, scope: task.scope,
    input: task.taskKind === "recognize" ? { fileName: (task.payload as { fileName: string }).fileName } : task.payload,
    status: job.status, attempt: job.attempt, createdAt: job.created_at, error: job.error, fallbackUntil: job.fallback_until,
    timing: timing(job), partial: job.partial_json ? JSON.parse(job.partial_json) as unknown : null, progressText: job.progress_text || "", stage: job.stage,
    result: job.result_json ? sanitizeTaskResult(task, JSON.parse(job.result_json) as unknown) : null };
}
/** 历史任务里存的 warnings 可能是旧文案（含 _items 等内部字段）；恢复展示时按当前规则重新收口。 */
function sanitizeTaskResult(task: TaskEnvelope, result: unknown) {
  if (task.taskKind !== "copilot" || !result || typeof result !== "object") return result;
  const warnings = (result as { warnings?: unknown }).warnings;
  if (!Array.isArray(warnings) || warnings.some(warning => typeof warning !== "string")) return result;
  const payload = task.payload as { stage?: string; items?: unknown[] } | null;
  return {
    ...(result as Record<string, unknown>),
    warnings: sanitizeCopilotWarnings(warnings as string[], {
      stage: payload?.stage ?? "builder",
      itemsEmpty: (payload?.items?.length ?? 0) === 0,
    }),
  };
}
function scheduleDrain() {
  if (drainScheduled || appLifecycle.isStopping()) return;
  drainScheduled = true;
  drainTimer = setTimeout(() => { drainScheduled = false; drain(); }, 0);
}

function drain() {
  if (appLifecycle.isStopping()) return;
  try {
    const db = dbOf();
    const now = Date.now();
    const expired = db.prepare("UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?, fallback_until=NULL WHERE status='awaiting_fallback' AND fallback_until<=? RETURNING fallback_agent_request_id")
      .all(fallbackExpired, now, now, now) as ExpiredChoice[];
    for (const item of expired) auditOpenJiuwenFallbackOutcome(item.fallback_agent_request_id ?? undefined, "choice_expired");
    db.prepare(`UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?, input_json=${retainInput}
      WHERE status='running' AND updated_at < ?`).run(staleMessage, now, now, now - 60_000);
    if (now - (lastCleanup.get(db) ?? 0) >= 60_000) {
      db.prepare(`UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?, input_json=${retainInput}
        WHERE status='queued' AND created_at < ?`).run("排队任务已过期，请重新提交", now, now, now - 30 * 60_000);
      db.prepare("DELETE FROM quote_estimate_jobs WHERE rowid IN (SELECT rowid FROM quote_estimate_jobs WHERE updated_at < ? AND status NOT IN ('queued','running') LIMIT 500)").run(now - retentionMs);
      // 审计表与幂等表无界增长：按批次清理（180 天 / 90 天），每次最多 500 行，避免长事务。
      try {
        db.prepare("DELETE FROM openjiuwen_agent_calls WHERE rowid IN (SELECT rowid FROM openjiuwen_agent_calls WHERE created_at_ms < ? LIMIT 500)")
          .run(now - 180 * 86_400_000);
      } catch { /* 未启用中台时表可能不存在 */ }
      try {
        db.prepare("DELETE FROM quote_write_requests WHERE rowid IN (SELECT rowid FROM quote_write_requests WHERE created_at < ? LIMIT 500)")
          .run(Math.floor(now / 1000) - 90 * 86_400);
      } catch { /* 旧库未建表时忽略 */ }
      lastCleanup.set(db, now);
    }
    for (const lane of ["fast", "slow"] as const) {
      const pending = db.prepare(`SELECT user_id,request_id FROM quote_estimate_jobs WHERE status='queued' AND lane=?
        AND NOT EXISTS (SELECT 1 FROM quote_estimate_jobs WHERE status='running' AND lane=?) ORDER BY created_at, rowid LIMIT 1`).get(lane, lane) as { user_id: number; request_id: string } | undefined;
      if (pending) dispatch(pending.user_id, pending.request_id, lane);
    }
  } catch (error) {
    // 保留 message：只打 error.name 时启动期迁移尚未完成等真实原因会被吞掉。
    console.warn("quote_ai_queue maintenance failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function dispatch(userId: number, requestId: string, lane: Job["lane"]) {
  if (appLifecycle.isStopping()) return;
  const key = keyOf(userId, requestId);
  if (runs.has(key)) return;
  const controller = new AbortController();
  runs.set(key, controller);
  void appLifecycle.track(() => run(userId, requestId, lane, controller)).catch(error => {
    console.warn("quote_ai_queue worker failed", error instanceof Error ? error.name : "unknown");
  }).finally(() => { runs.delete(key); });
}

async function run(userId: number, requestId: string, lane: Job["lane"], controller: AbortController) {
  const db = dbOf();
  const claim = db.prepare(`UPDATE quote_estimate_jobs SET status='running', started_at=coalesce(started_at,?), updated_at=? WHERE user_id=? AND request_id=? AND status='queued'
    AND NOT EXISTS (SELECT 1 FROM quote_estimate_jobs WHERE lane=? AND status='running')
    AND NOT EXISTS (SELECT 1 FROM quote_estimate_jobs WHERE lane=? AND status='queued' AND (created_at, rowid) <
      (SELECT created_at, rowid FROM quote_estimate_jobs WHERE user_id=? AND request_id=?))`).run(Date.now(), Date.now(), userId, requestId, lane, lane, userId, requestId);
  if (!claim.changes) return;
  const heartbeat = setInterval(() => {
    try {
      // 写-写冲突时本次心跳让位；updated_at 有 60s 容忍度，不因一次 BUSY 误杀任务。
      claimOrYieldOnBusy(() => db.prepare("UPDATE quote_estimate_jobs SET updated_at=? WHERE user_id=? AND request_id=? AND status='running'").run(Date.now(), userId, requestId));
    } catch { controller.abort(); }
  }, 10_000);
  const deadline = setTimeout(() => controller.abort(), 6 * 60_000);
  try {
    const row = db.prepare("SELECT input_json, fallback_model FROM quote_estimate_jobs WHERE user_id=? AND request_id=?").get(userId, requestId) as { input_json: string; fallback_model: number };
    const task = envelope(row.input_json);
    const input = task ? null : BuilderEstimateInputSchema.parse(JSON.parse(row.input_json));
    let progressText = "", lastFlush = 0;
    const allowText = !!task && !isFocusedReview(task) && ["contractReview", "advice", "optimize", "copilot"].includes(task.taskKind);
    const onProgress: Parameters<typeof withAiTaskProgress>[0] = event => {
      if (controller.signal.aborted) return;
      if (event.type === "firstToken") db.prepare("UPDATE quote_estimate_jobs SET first_token_at=? WHERE user_id=? AND request_id=? AND status='running' AND first_token_at IS NULL").run(Date.now(), userId, requestId);
      if (event.type === "snapshot") db.prepare("UPDATE quote_estimate_jobs SET partial_json=?,stage=? WHERE user_id=? AND request_id=? AND status='running'").run(JSON.stringify(event.result), event.stage, userId, requestId);
      if (event.type === "text" && allowText) {
        progressText = (event.replace ? event.text : progressText + event.text).slice(0, 16_000);
        if (event.replace || Date.now() - lastFlush >= 200) {
          db.prepare("UPDATE quote_estimate_jobs SET progress_text=? WHERE user_id=? AND request_id=? AND status='running'").run(progressText, userId, requestId); lastFlush = Date.now();
        }
      }
    };
    const handlers = await import("./quoteAiTaskHandlers");
    // Retry one transient failure; never retry invalid business evidence, role or money validation.
    const maxAttempts = task || row.fallback_model === 1 ? 1 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      db.prepare("UPDATE quote_estimate_jobs SET attempt=?, updated_at=? WHERE user_id=? AND request_id=? AND status='running'").run(attempt, Date.now(), userId, requestId);
      try {
        controller.signal.throwIfAborted();
        const result = await withAgentFallbackMode(row.fallback_model === 1, () => withAiActor(userId, () => withAiLane(lane, () => withAiTaskProgress(onProgress, () => task
          ? handlers.executeQuoteAiTask(task.taskKind, task.payload, userId, controller.signal)
          : estimateBuilderWithAi(input!, { userId, actor: handlers.quoteAiTaskActor(userId), signal: controller.signal, operationTimeoutMs: 170_000 })))));
        controller.signal.throwIfAborted();
        const finished = db.prepare(`UPDATE quote_estimate_jobs SET status='succeeded', result_json=?, error=NULL, clarification_questions=NULL, finished_at=?, updated_at=?, input_json=${retainInput} WHERE user_id=? AND request_id=? AND status='running'`).run(JSON.stringify(result), Date.now(), Date.now(), userId, requestId);
        if (!finished.changes) {
          // 任务已被 stale 判定改成 failed；保留日志，避免“模型调用已计费但结果无痕丢弃”。
          const current = db.prepare("SELECT status FROM quote_estimate_jobs WHERE user_id=? AND request_id=?").get(userId, requestId) as { status: string } | undefined;
          console.warn("quote_ai_queue late result discarded", requestId, "currentStatus=", current?.status ?? "missing");
        }
        return;
      } catch (error) {
        if (error instanceof AgentFallbackChoiceRequired) throw error;
        if (attempt < maxAttempts && !controller.signal.aborted && error instanceof TRPCError && ["SERVICE_UNAVAILABLE", "TIMEOUT"].includes(error.code)) continue;
        throw error;
      }
    }

  } catch (error) {
    if (error instanceof AgentFallbackChoiceRequired && !controller.signal.aborted) {
      const now = Date.now();
      const parked = db.prepare("UPDATE quote_estimate_jobs SET status='awaiting_fallback', fallback_until=?, fallback_agent_request_id=?, updated_at=?, stage=? WHERE user_id=? AND request_id=? AND status='running' AND fallback_model=0")
        .run(now + fallbackWindowMs, error.agentRequestId ?? null, now, "智能体响应超时，等待是否切换默认模型", userId, requestId);
      if (parked.changes) return;
    }
    const clarification = builderClarificationQuestions(error);
    const message = controller.signal.aborted ? "本次估算已停止，需求已保留，可重新估算" : error instanceof TRPCError ? error.message : "后台估算未完成，需求已保留，请重试";
    db.prepare(`UPDATE quote_estimate_jobs SET status='failed', error=?, clarification_questions=?, finished_at=?, updated_at=?, input_json=${retainInput} WHERE user_id=? AND request_id=? AND status='running'`)
      .run(message.slice(0, 500), clarification?.length ? JSON.stringify(clarification) : null, Date.now(), Date.now(), userId, requestId);
  } finally {
    clearInterval(heartbeat); clearTimeout(deadline);
    scheduleDrain();
  }
}
function startRaw(userId: number, requestId: string, parsed: unknown, initial?: { result: unknown; stage: string } | null) {
  const db = dbOf();
  const encoded = JSON.stringify(parsed);
  db.transaction(() => {
    db.prepare("DELETE FROM quote_estimate_jobs WHERE user_id=? AND request_id=? AND status NOT IN ('queued','running') AND updated_at < ?").run(userId, requestId, Date.now() - retentionMs);
    const previous = db.prepare("SELECT input_json FROM quote_estimate_jobs WHERE user_id=? AND request_id=?").get(userId, requestId) as { input_json: string } | undefined;
    if (previous) {
      const oldTask = envelope(previous.input_json), nextTask = envelope(encoded);
      if (previous.input_json !== encoded && (!oldTask || !nextTask || oldTask.fingerprint !== nextTask.fingerprint)) throw new TRPCError({ code: "CONFLICT", message: "该估算请求已用于其他需求，请重新提交" });
      return;
    }
    const personal = db.prepare("SELECT count(*) AS n FROM quote_estimate_jobs WHERE user_id=? AND status IN ('queued','running','awaiting_fallback')").get(userId) as { n: number };
    if (personal.n >= 10) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "已有估算正在后台进行，请返回原任务查看" });
    const active = db.prepare("SELECT count(*) AS n FROM quote_estimate_jobs WHERE status IN ('queued','running','awaiting_fallback')").get() as { n: number };
    if (active.n >= 50) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "估算服务繁忙，请稍后重试；需求已保留" });
    const task = envelope(encoded);
    const lane = task && (isFocusedReview(task) || ["rewrite", "copilot", "parseRequirement"].includes(task.taskKind)) ? "fast" : "slow";
    db.prepare("INSERT INTO quote_estimate_jobs(user_id,request_id,input_json,status,created_at,updated_at,lane,partial_json,stage,task_kind,task_scope,attachment_name) VALUES (?,?,?,'queued',?,?,?,?,?,?,?,?)").run(userId, requestId, encoded, Date.now(), Date.now(), lane, initial ? JSON.stringify(initial.result) : null, initial?.stage ?? null, task?.taskKind ?? null, task?.scope ?? null, task?.taskKind === "recognize" ? (task.payload as { fileName: string }).fileName : null);
  }).immediate();
  const job = find(userId, requestId);
  if (job.status === "queued") scheduleDrain();
  return job;
}
export function startQuoteEstimate(userId: number, requestId: string, input: BuilderEstimateInput) {
  return view(startRaw(userId, requestId, BuilderEstimateInputSchema.parse(input)));
}
export async function startQuoteAiTask(userId: number, requestId: string, kind: QuoteAiTaskKind, scope: string, input: unknown) {
  const handlers = await import("./quoteAiTaskHandlers");
  const payload = handlers.validateQuoteAiTask(kind, input);
  const fingerprint = createHash("sha256").update(JSON.stringify({ kind, scope, payload })).digest("hex");
  const exists = dbOf().prepare("SELECT 1 FROM quote_estimate_jobs WHERE user_id=? AND request_id=? AND (status IN ('queued','running') OR updated_at >= ?)").get(userId, requestId, Date.now() - retentionMs);
  if (exists) await handlers.assertQuoteAiTaskReadable(kind, payload, userId);
  const initial = exists ? null : await handlers.prepareQuoteAiTaskSnapshot(kind, payload, userId);
  return taskView(startRaw(userId, requestId, { taskKind: kind, scope, payload, fingerprint } satisfies TaskEnvelope, initial));
}
async function assertJobReadable(job: Job) {
  if (job.task_kind !== "contractReview") return;
  const { assertQuoteAiTaskReadable } = await import("./quoteAiTaskHandlers");
  await assertQuoteAiTaskReadable(job.task_kind, envelope(job.input_json)?.payload, job.user_id);
}

export async function getQuoteAiTask(userId: number, requestId: string) {
  const job = find(userId, requestId, true);
  await assertJobReadable(job);
  if (job.status === "queued") scheduleDrain();
  return taskView(job);
}
export async function latestQuoteAiTask(userId: number, scope: string) {
  const row = dbOf().prepare(`SELECT request_id FROM quote_estimate_jobs WHERE user_id=? AND task_scope=?
    AND (status IN ('queued','running') OR updated_at >= ?) ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(userId, scope, Date.now() - retentionMs) as { request_id: string } | undefined;
  return row ? getQuoteAiTask(userId, row.request_id) : null;
}
export type QuoteEstimateStatusView = { requestId: string; status: Job["status"]; error: string | null; stage: string | null; updatedAt: number };
/**
 * 报价列表「进行中的报价」只查询当前账号、纯估算任务的状态；
 * 不返回需求原文或估算结果，避免把业务内容带到列表页。
 */
export function listQuoteEstimateStatuses(userId: number, requestIds: string[]): QuoteEstimateStatusView[] {
  const ids = [...new Set(requestIds)].slice(0, 10);
  if (!ids.length) return [];
  const db = dbOf();
  const now = Date.now();
  const placeholders = ids.map(() => "?").join(",");
  // 与 find() 一致：运行中任务 60 秒没有心跳视为后台中断，列表不能永久显示“生成中”。
  db.prepare(`UPDATE quote_estimate_jobs SET status='failed', error=?, finished_at=?, updated_at=?
    WHERE user_id=? AND task_kind IS NULL AND request_id IN (${placeholders}) AND status='running' AND updated_at < ?`)
    .run(staleMessage, now, now, userId, ...ids, now - 60_000);
  const rows = db.prepare(`SELECT request_id,status,error,stage,updated_at FROM quote_estimate_jobs
    WHERE user_id=? AND task_kind IS NULL AND request_id IN (${placeholders})
      AND (status IN ('queued','running') OR updated_at >= ?) ORDER BY created_at DESC, rowid DESC`)
    .all(userId, ...ids, now - retentionMs) as Array<{ request_id: string; status: Job["status"]; error: string | null; stage: string | null; updated_at: number }>;
  if (rows.some(row => row.status === "queued")) scheduleDrain();
  return rows.map(row => ({ requestId: row.request_id, status: row.status, error: row.error, stage: row.stage, updatedAt: row.updated_at }));
}
function cancelJob(userId: number, requestId: string, expectTask: boolean, message: string) {
  find(userId, requestId, expectTask);
  const now = Date.now();
  const result = dbOf().prepare(`UPDATE quote_estimate_jobs SET status='cancelled', error=?, finished_at=?, updated_at=?, fallback_until=NULL, input_json=${retainInput}
    WHERE user_id=? AND request_id=? AND status IN ('queued','running','awaiting_fallback')`).run(message, now, now, userId, requestId);
  if (result.changes) {
    runs.get(keyOf(userId, requestId))?.abort();
    scheduleDrain();
  }
  return find(userId, requestId, expectTask);
}
export async function cancelQuoteAiTask(userId: number, requestId: string) {
  await assertJobReadable(find(userId, requestId, true));
  return taskView(cancelJob(userId, requestId, true, "已取消，输入和已有内容已保留"));
}
export function getQuoteEstimate(userId: number, requestId: string) {
  const job = find(userId, requestId, false);
  if (job.status === "queued") scheduleDrain();
  return view(job);
}
export function cancelQuoteEstimate(userId: number, requestId: string) {
  return view(cancelJob(userId, requestId, false, "已取消估算，需求和已有明细均已保留"));
}

export function decideQuoteAgentFallback(userId: number, requestId: string, accept: boolean) {
  const job = find(userId, requestId);
  if (job.status !== "awaiting_fallback") return { changed: false };
  const now = Date.now();
  const next = accept ? "queued" : "cancelled";
  const result = dbOf().prepare(`UPDATE quote_estimate_jobs SET status=?, fallback_model=?, fallback_until=NULL, updated_at=?,
    finished_at=?, error=?, stage=?, progress_text=CASE WHEN ? THEN '' ELSE progress_text END
    WHERE user_id=? AND request_id=? AND status='awaiting_fallback' AND fallback_until>? RETURNING fallback_agent_request_id`)
    .get(next, Number(accept), now, accept ? null : now, accept ? null : "已结束生成，输入和已有结果已保留",
      accept ? "已确认使用默认模型" : null, Number(accept), userId, requestId, now) as ExpiredChoice | undefined;
  auditOpenJiuwenFallbackOutcome(result?.fallback_agent_request_id ?? undefined, accept ? "user_confirmed" : "user_declined");
  if (result && accept) scheduleDrain();
  return { changed: Boolean(result) };
}

if (process.env.NODE_ENV !== "test") {
  // Resume queued jobs after a process restart, even if no browser is polling.
  const worker = runtime as typeof runtime & { __quoteEstimateWorker?: ReturnType<typeof setInterval> };
  if (worker.__quoteEstimateWorker) clearInterval(worker.__quoteEstimateWorker);
  workerTimer = worker.__quoteEstimateWorker = setInterval(drain, 15_000).unref();
  scheduleDrain();
}
