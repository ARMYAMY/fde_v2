/**
 * 「AI 服务繁忙」前端自动重试（层③ AI 动作专用）。
 *
 * 背景：后端 AI 资源闸门（api/services/aiResources.ts）单用户并发 1、
 * 每用户 10 次/分钟、全局并发 2，瞬时被页面其它 AI 组件占住时直接抛
 * `AI服务繁忙，请稍后重试`（429/500），需要用户手动再点一次。
 * 这里把「busy」这类可瞬时恢复的失败做成限次指数退避重试：
 * - 只在 busy/繁忙/429/503 上重试，其它错误（配置缺失、401、参数错、已取消）不重试；
 * - busy 是闸门在拿到配额之前拒绝，失败本身不消耗上游额度，因此重试不放大额度消耗；
 * - 重试次数很少（默认 3 次，合计约 7 秒），耗尽后抛可读错误，不静默失败。
 */

/** 额外重试次数（总尝试次数 = 重试次数 + 1）。 */
export const AI_BUSY_RETRY_COUNT = 3;
/** 首次重试等待，后续按 2 倍递增。 */
export const AI_BUSY_RETRY_BASE_MS = 1_000;
/** 单次重试等待上限，避免退避过长把用户晾在那里。 */
export const AI_BUSY_RETRY_MAX_MS = 8_000;

/** 可瞬时恢复的繁忙类错误特征。 */
const BUSY_TEXT = /(服务繁忙|繁忙|busy|\b429\b|\b503\b)/i;
/** 已取消/中止的请求重试也没意义。 */
const CANCELLED_TEXT = /(已取消|已中止|aborted|cancelled|canceled)/i;

export type AiRetryInfo = {
  /** 第几次重试（1 起）。 */
  retry: number;
  maxRetries: number;
  /** 本次重试前的等待毫秒数。 */
  delayMs: number;
};

export type AiRetryOptions = {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** 每次真正重试前回调，用于 UI 显示「重试中…」。 */
  onRetry?: (info: AiRetryInfo) => void;
  /** 组件卸载或用户点了新的动作时中止后续重试。 */
  isCancelled?: () => boolean;
  /** 便于测试替换，默认 setTimeout。 */
  sleep?: (ms: number) => Promise<void>;
};

/** 重试耗尽后的可读错误（保留原始失败信息）。 */
export class AiBusyRetryExhaustedError extends Error {
  readonly attempts: number;
  constructor(attempts: number, retries: number, cause?: unknown) {
    const tail = cause instanceof Error && cause.message ? `（${cause.message}）` : "";
    super(`AI 服务繁忙，已自动重试 ${retries} 次仍失败，请稍后再点一次${tail}`);
    this.name = "AiBusyRetryExhaustedError";
    this.attempts = attempts;
  }
}

type ErrorLike = {
  message?: unknown;
  code?: unknown;
  httpStatus?: unknown;
  data?: { code?: unknown; httpStatus?: unknown; message?: unknown } | null;
  cause?: unknown;
};

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message ?? "";
  const nested = (value as ErrorLike | null | undefined)?.message;
  return typeof nested === "string" ? nested : "";
}

/** 从 tRPC / Error / 任意抛出的值里抽出可用于判定的文本、状态码与错误码。 */
function errorFacts(error: unknown): { text: string; status?: number; code?: string } {
  const errorLike = error as ErrorLike | null | undefined;
  const data = errorLike?.data ?? undefined;
  const texts = [textOf(error), textOf(data?.message), textOf(errorLike?.cause)].filter(Boolean);
  const status = [errorLike?.httpStatus, data?.httpStatus]
    .map(value => (typeof value === "number" ? value : Number(value)))
    .find(value => Number.isInteger(value) && value >= 400 && value <= 599);
  const code = typeof errorLike?.code === "string" ? errorLike.code : typeof data?.code === "string" ? data.code : undefined;
  return { text: texts.join(" | "), status, code };
}

/** busy / 服务繁忙 / 429 / 503 类错误才值得自动重试。 */
export function isAiBusyError(error: unknown): boolean {
  if (!error) return false;
  const { text, status, code } = errorFacts(error);
  if (CANCELLED_TEXT.test(text)) return false;
  if (status === 429 || status === 503) return true;
  if (code === "TOO_MANY_REQUESTS" || code === "SERVICE_UNAVAILABLE") return true;
  return BUSY_TEXT.test(text);
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function delayFor(retry: number, baseDelayMs: number, maxDelayMs: number): number {
  return Math.min(baseDelayMs * 2 ** (retry - 1), maxDelayMs);
}

/**
 * 跑一次 AI 动作，busy 失败时自动重试；重试耗尽抛 AiBusyRetryExhaustedError，
 * 非 busy 失败立即抛出（保留原始错误，交由调用方按老口径展示）。
 */
export async function withAiBusyRetry<T>(run: () => Promise<T>, options: AiRetryOptions = {}): Promise<T> {
  const {
    retries = AI_BUSY_RETRY_COUNT,
    baseDelayMs = AI_BUSY_RETRY_BASE_MS,
    maxDelayMs = AI_BUSY_RETRY_MAX_MS,
    onRetry,
    isCancelled,
    sleep = defaultSleep,
  } = options;
  const maxRetries = Math.max(0, retries);
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await run();
    } catch (error) {
      const busy = isAiBusyError(error);
      if (!busy) throw error;
      if (attempt > maxRetries) {
        if (maxRetries > 0) throw new AiBusyRetryExhaustedError(attempt, maxRetries, error);
        throw error;
      }
      const delayMs = delayFor(attempt, baseDelayMs, maxDelayMs);
      onRetry?.({ retry: attempt, maxRetries, delayMs });
      await sleep(delayMs);
      if (isCancelled?.()) throw error;
    }
  }
}
