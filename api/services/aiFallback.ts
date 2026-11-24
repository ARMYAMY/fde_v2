/**
 * 请求发起阶段的兜底切换。
 *
 * 链路顺序来自 `resolveAiChain()`：首选连接的首选模型 → 同连接兜底模型 → 下一条连接……
 * 只在「还没拿到响应」时切换（连不通 / 鉴权失败 / 5xx / 超时 / 429）。
 * 一旦上游开始返回（尤其是 SSE 已转发给浏览器），绝不切换：
 * 半截内容与重复计费比一次失败更难解释，交给调用方按原有错误处理。
 */
import { resolveAiChain } from "./aiServiceConfig";
import { providerCall, type AiSnapshot } from "./aiProvider";
import { AiServiceError } from "./aiResources";

/** 单次业务请求最多尝试几条「连接 × 模型」组合；再长只会把等待时间翻倍。 */
export function aiFallbackAttempts() {
  const value = Number(process.env.AI_FALLBACK_MAX_ATTEMPTS);
  return Number.isInteger(value) && value > 0 ? value : 3;
}

/** 只有通道类失败值得换一条链路重试；配置缺失 / 停用 / 本机并发限流重试也没用。 */
function retryable(error: unknown) {
  return (
    error instanceof AiServiceError &&
    (error.code === "network" || error.code === "provider")
  );
}

export type AiOpenedCall = {
  config: AiSnapshot;
  call: ReturnType<typeof providerCall>;
  response: Response;
};

/**
 * 依次尝试链路直到某个「连接 × 模型」返回响应。
 * `start` 必须自己用传入的 config/call 组装请求体，切换时才会带上新连接的地址与模型。
 */
export async function openAiCall(
  purpose: string,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    userId?: number;
    maxAttempts?: number;
  },
  start: (
    config: AiSnapshot,
    call: ReturnType<typeof providerCall>
  ) => Promise<Response>
): Promise<AiOpenedCall> {
  if (options.signal?.aborted)
    throw new AiServiceError("network", "AI请求已取消");
  const chain = resolveAiChain();
  const max = Math.min(chain.length, Math.max(1, options.maxAttempts ?? aiFallbackAttempts()));
  let lastError: unknown;
  for (let index = 0; index < max; index += 1) {
    if (options.signal?.aborted)
      throw new AiServiceError("network", "AI请求已取消");
    const config = chain[index];
    // 并发/配额限流由 acquireAiSlot 抛出，直接交给调用方，不浪费后续连接。
    const call = providerCall(
      config,
      purpose,
      options.signal,
      options.timeoutMs ?? 3 * 60_000,
      options.userId
    );
    try {
      const response = await start(config, call);
      return { config, call, response };
    } catch (error) {
      lastError = error;
      call.abort();
      call.finish(options.signal?.aborted ? "cancelled" : "failed");
      if (options.signal?.aborted || !retryable(error) || index + 1 >= max) throw error;
      // 只记链路序号与错误类别，不落上游响应体，避免把凭据/业务内容带进日志。
      console.info(
        JSON.stringify({
          event: "ai_fallback",
          purpose,
          fromIndex: index,
          toIndex: index + 1,
          model: config.model,
          code: (error as AiServiceError).code,
          status: (error as AiServiceError).status,
        })
      );
    }
  }
  throw lastError ?? new AiServiceError("provider", "AI服务调用未发起");
}
