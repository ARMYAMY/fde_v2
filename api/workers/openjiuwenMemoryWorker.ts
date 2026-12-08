/**
 * 记忆沉淀 worker：每 60 秒领取 pending 任务，生成脱敏记忆文本，
 * 调用绑定记忆库的专用智能体触发平台自动萃取；失败指数退避。
 * FEATURE_OPENJIUWEN_MEMORY_AUTO 关闭时不启动。
 */
import { env } from "../lib/env";
import { getSqliteClient } from "../queries/connection";
import { auditOpenJiuwenFallback, callOpenJiuwenAgent, OpenJiuwenError } from "../integrations/openjiuwen";
import { resolveOpenJiuwenConfig, resolveOpenJiuwenDataLink } from "../services/openjiuwenConfig";
import { claimMemoryJobs, markFailed, markSubmitted, type MemoryJob } from "../services/openjiuwenMemoryJobs";
import { buildContractMemoryEntry, buildQuoteMemoryEntry } from "../services/openjiuwenMemoryEntry";
import { appLifecycle } from "../core/runtime/lifecycle";

const INTERVAL_MS = 60_000;
const MAX_JOBS = 3;
const TERMINAL_QUOTE_STATUSES = new Set(["accepted", "rejected", "expired", "archived"]);

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let kickoff: ReturnType<typeof setTimeout> | undefined;
appLifecycle.onStop("openjiuwen-memory", () => {
  if (timer) clearInterval(timer);
  clearTimeout(kickoff);
});

function currentQuoteStatus(quoteId: number): string | null {
  const row = getSqliteClient().prepare("SELECT status, deleted_at AS deletedAt FROM quotes WHERE id = ?").get(quoteId) as
    | { status: string; deletedAt: number | null }
    | undefined;
  if (!row || row.deletedAt != null) return null;
  return row.status;
}

function currentContractStatus(contractId: number): string | null {
  const row = getSqliteClient().prepare("SELECT status FROM quote_contracts WHERE id = ?").get(contractId) as
    | { status: string }
    | undefined;
  return row?.status ?? null;
}

function memoryText(job: MemoryJob): string | null {
  if (job.sourceType === "quote" && job.quoteId != null) return buildQuoteMemoryEntry(job.quoteId, job.revisionNo);
  if (job.sourceType === "contract" && job.contractId != null) return buildContractMemoryEntry(job.contractId);
  return null;
}

export async function runOpenJiuwenMemoryWorkerOnce(): Promise<number> {
  if (running || appLifecycle.isStopping()) return 0;
  running = true;
  try { return await appLifecycle.track(runMemoryBatch); }
  finally { running = false; }
}

async function runMemoryBatch(): Promise<number> {
  if (!env.featureOpenjiuwenMemoryAuto) return 0;
  const config = resolveOpenJiuwenConfig();
  const link = resolveOpenJiuwenDataLink();
  if (!config || !link.memoryAgentShortCode || !link.memoryRepositoryId) return 0;
  const jobs = claimMemoryJobs(MAX_JOBS);
  if (!jobs.length) return 0;
  let submitted = 0;
  for (const job of jobs) {
    try {
      // sent 之后已经推进到终态：跳过中间态，只沉淀最终结果，避免同一修订写两条。
      if (job.sourceType === "quote" && job.quoteId != null && job.triggerStatus === "sent") {
        const status = currentQuoteStatus(job.quoteId);
        if (!status || TERMINAL_QUOTE_STATUSES.has(status)) {
          markSubmitted(job.id, { requestId: null, responseBrief: `superseded_by:${status ?? "missing"}` });
          continue;
        }
      }
      // 定稿后已签署：只沉淀签署结果，避免同一合同写两条。
      if (job.sourceType === "contract" && job.contractId != null && job.triggerStatus === "finalized") {
        const status = currentContractStatus(job.contractId);
        if (status === "signed" || status === "void" || !status) {
          markSubmitted(job.id, { requestId: null, responseBrief: `superseded_by:${status ?? "missing"}` });
          continue;
        }
      }
      const text = memoryText(job);
      if (!text) {
        markFailed(job.id, "未生成可写的记忆条目（单据缺失或无可出域字段）");
        continue;
      }
      const originLabel = job.sourceType === "quote" ? "记忆沉淀 · 报价确认" : "记忆沉淀 · 合同确认";
      const reply = await callOpenJiuwenAgent(
        { ...config, shortCode: link.memoryAgentShortCode },
        `请把以下已确认口径沉淀为长期记忆，只回复一条整理后的记忆文本，不要追问、不要调用工具：\n${text}`,
        {
          channel: "memory_write",
          operationTimeoutMs: 60_000,
          longTermMemory: {
            enable_extract: true,
            enable_retrieve: true,
            memory_repo_id: link.memoryRepositoryId ?? "",
          },
          context: { originLabel, quoteId: job.quoteId, contractId: job.contractId },
        }
      );
      markSubmitted(job.id, { requestId: reply.requestId, responseBrief: reply.text.slice(0, 120) });
      submitted++;
    } catch (error) {
      const message = error instanceof OpenJiuwenError ? `${error.kind}: ${error.message}` : "unknown";
      markFailed(job.id, message);
      auditOpenJiuwenFallback(error, "memory_write", {
        shortCode: link.memoryAgentShortCode,
        originLabel: job.sourceType === "quote" ? "记忆沉淀 · 报价确认" : "记忆沉淀 · 合同确认",
        quoteId: job.quoteId,
        contractId: job.contractId,
      });
    }
  }
  return submitted;
}

export function startOpenjiuwenMemoryWorker(): typeof timer {
  if (appLifecycle.isStopping()) return null;
  if (timer) return timer;
  if (!env.featureOpenjiuwenMemoryAuto) return null;
  timer = setInterval(() => {
    void runOpenJiuwenMemoryWorkerOnce()
      .catch(error => console.warn("oj_memory_worker failed", error instanceof Error ? error.message : ""));
  }, INTERVAL_MS);
  timer.unref?.();
  kickoff = setTimeout(() => void runOpenJiuwenMemoryWorkerOnce().catch(() => {}), 5_000);
  kickoff.unref?.();
  return timer;
}
