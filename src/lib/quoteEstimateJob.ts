import type { BuilderClarificationAnswer, BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";

export type EstimateJobRef = { requestId: string; content: string; priceBookId: number; provisional?: boolean; clarificationAnswers?: BuilderClarificationAnswer[] };

/** 估算指针按草稿隔离：同一页面可以有多份未保存报价，各自接回自己的后台任务。 */
export function quoteEstimateJobKey(userId: number | undefined, scope: string): string {
  return `fde:quote-estimate:${userId ?? "anonymous"}:${window.location.hash.split("?")[0]}:${scope}`;
}
/** 旧版未分草稿的单页指针，仅用于一次性迁移。 */
export function legacyQuoteEstimateJobKey(userId: number | undefined): string {
  return `fde:quote-estimate:${userId ?? "anonymous"}:#/quotes/builder`;
}
export function readEstimateJobRef(key: string, storage: Storage = sessionStorage): EstimateJobRef | undefined {
  try {
    const saved = JSON.parse(storage.getItem(key) || "null") as EstimateJobRef | null;
    if (saved && /^[A-Za-z0-9_-]{1,128}$/.test(saved.requestId) && typeof saved.content === "string" && saved.content.length <= 20_000 && Number.isSafeInteger(saved.priceBookId) && saved.priceBookId > 0) {
      if (saved.provisional !== undefined && typeof saved.provisional !== "boolean") return undefined;
      if (saved.clarificationAnswers !== undefined) {
        if (!Array.isArray(saved.clarificationAnswers) || saved.clarificationAnswers.length > 12) return undefined;
        if (saved.clarificationAnswers.some(item => !item || typeof item.question !== "string" || !item.question.trim() || item.question.length > 500 || typeof item.answer !== "string" || !item.answer.trim() || item.answer.length > 500)) return undefined;
      }
      return saved;
    }
  } catch { /* Full draft remains an independent recovery path. */ }
}
export function writeEstimateJobRef(key: string, job?: EstimateJobRef, storage: Storage = sessionStorage) {
  try { if (job) storage.setItem(key, JSON.stringify(job)); else storage.removeItem(key); } catch { /* Main draft shows storage availability. */ }
}
type JobView = { status: string; attempt: number; result: BuilderEstimateResult | null; error: string | null; questions?: string[]; fallbackUntil?: number | null };
export type EstimateJobClient = {
  start: { mutate: (input: { requirement: string; priceBookId: number; requestId: string; provisional?: boolean; clarificationAnswers?: BuilderClarificationAnswer[] }, opts?: { signal?: AbortSignal }) => Promise<JobView> };
  get: { query: (input: { requestId: string }, opts?: { signal?: AbortSignal }) => Promise<JobView> };
};
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(new DOMException("Detached", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
/** Retrying start is safe: the server binds requestId to an immutable input, not another model run. */
export async function waitForQuoteEstimate(client: EstimateJobClient, job: EstimateJobRef, signal: AbortSignal, onStatus: (message: string) => void, resume = false, chooseFallback?: (requestId: string, until: number, signal: AbortSignal) => Promise<void>): Promise<BuilderEstimateResult> {
  let submitted = false;
  let failures = 0;
  let offeredUntil: number | null = null;
  while (!signal.aborted) {
    let state: JobView;
    try {
      state = (submitted || resume)
        ? await client.get.query({ requestId: job.requestId }, { signal })
        : await client.start.mutate({ requestId: job.requestId, priceBookId: job.priceBookId, requirement: job.content, provisional: job.provisional, clarificationAnswers: job.clarificationAnswers }, { signal });
      submitted = true;
      failures = 0;
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as { data?: { code?: string } } | null | undefined)?.data?.code;
      // A missing ID could be an expired estimate. Only an explicit user action starts a new job.
      if (code && !["INTERNAL_SERVER_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE"].includes(code)) {
        Object.assign(error as object, { terminalJob: true });
        throw error;
      }
      if (++failures > 8) throw new Error("暂时无法连接后台。任务记录已保留，返回页面可继续查看，请勿重复提交。");
      onStatus("连接暂时中断，正在恢复任务状态；后台估算不会因此取消。");
      await pause(Math.min(failures * 1000, 10_000), signal);
      continue;
    }
    if (state.status === "succeeded" && state.result) return state.result;
    if (state.status === "awaiting_fallback") {
      onStatus("智能体响应超时，等待是否切换默认模型。");
      if (state.fallbackUntil != null && state.fallbackUntil !== offeredUntil) {
        offeredUntil = state.fallbackUntil;
        await chooseFallback?.(job.requestId, offeredUntil, signal);
      }
      await pause(500, signal);
      continue;
    }
    if (state.status !== "queued" && state.status !== "running") {
      const error = new Error(state.error || "估算未完成，需求已保留，可重新估算。");
      Object.assign(error, { terminalJob: true, questions: state.questions ?? [] });
      throw error;
    }
    onStatus(state.attempt > 1 ? "上次响应中断，后台正在自动重试。可以离开页面，返回后继续查看。" : "正在后台拆解需求、估算角色与人天。可以离开或刷新页面，回来后继续查看。");
    await pause(2000, signal);
  }
  signal.throwIfAborted();
  throw new Error("已停止查看任务");
}
