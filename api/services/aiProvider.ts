import { randomUUID } from "node:crypto";
import { acquireAiSlot, aiActor, AiServiceError } from "./aiResources";

export type AiSnapshot = {
  apiKey: string;
  baseUrl: string;
  model: string;
  audioModel: string;
  /** 商汤端点的「深度思考」开关，随 chat/completions 请求显式下发。 */
  thinkingEnabled: boolean;
  version: number;
};

/**
 * 深度思考参数：token.sensetime.com 实测 deepseek-v4.1 / qwen3.8 / glm-5.3
 * 均识别 `thinking.type`；sensenova-6.8-flash 会忽略该参数（模型本身不提供关闭）。
 * 开启与关闭都显式下发，避免依赖上游默认值。
 */
export function thinkingParams(config: Pick<AiSnapshot, "thinkingEnabled">) {
  return { thinking: { type: config.thinkingEnabled ? "enabled" : "disabled" } };
}
export const aiTimeout = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Lease covers headers AND body. Call finish only when the body has completed. */
export function providerCall(
  config: AiSnapshot,
  purpose: string,
  signal?: AbortSignal,
  timeoutMs = 3 * 60_000,
  userId = aiActor(),
  /** 审计口径：本次调用实际使用的模型（向量/重排模型与对话模型不同）。 */
  modelLabel?: string
) {
  // A disconnected caller must not acquire a slot or start another request.
  if (signal?.aborted) throw new AiServiceError("network", "AI请求已取消");
  const release = acquireAiSlot(userId);
  const controller = new AbortController();
  const started = Date.now(),
    requestId = randomUUID();
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function finish(status: string, usage?: unknown) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    release();
    // Bounded metadata only; provider errors and document content are never logged.
    const u = usage as Record<string, unknown> | undefined;
    const tokens =
      u &&
      [u.prompt_tokens, u.completion_tokens, u.total_tokens].every(
        v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
      )
        ? {
            prompt: u.prompt_tokens,
            completion: u.completion_tokens,
            total: u.total_tokens,
          }
        : null;
    console.info(
      JSON.stringify({
        event: "ai_call",
        requestId,
        userId: userId ?? null,
        purpose,
        configVersion: config.version,
        model:
          modelLabel ??
          (purpose.includes("audio") ? config.audioModel : config.model),
        started,
        elapsedMs: Date.now() - started,
        status,
        usage: tokens,
      })
    );
  }
  function onAbort() {
    controller.abort();
    // Release even if an upstream transport/body ignores cancellation.
    finish(signal?.aborted ? "cancelled" : "aborted");
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  else timer = setTimeout(onAbort, timeoutMs);
  return {
    signal: controller.signal,
    abort: onAbort,
    async fetch(
      endpoint:
        | "/v1/chat/completions"
        | "/v1/audio/transcriptions"
        | "/v1/models"
        | "/v1/embeddings"
        | "/v1/rerank",
      // body 保持可选：/v1/models 是 GET 且 aiServiceConfig 以 undefined 调用；
      // embeddings/rerank 由调用方传 JSON body。
      body?: string | FormData
    ) {
      const headerTimer = setTimeout(
        onAbort,
        Math.min(timeoutMs, aiTimeout("AI_CHAT_IDLE_TIMEOUT_MS", 20 * 60_000))
      );
      try {
        if (controller.signal.aborted) throw new AiServiceError("network", "AI请求已中止或超时");
        const response = await abortableProvider(
          fetch(`${config.baseUrl}${endpoint}`, {
            method: endpoint === "/v1/models" ? "GET" : "POST",
            redirect: "error",
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${config.apiKey}`,
              ...(typeof body === "string"
                ? { "Content-Type": "application/json" }
                : {}),
            },
            ...(body === undefined ? {} : { body }),
          }).then(response => {
            if (controller.signal.aborted) {
              void response.body?.cancel().catch(() => undefined);
              throw new AiServiceError("network", "AI请求已中止或超时");
            }
            return response;
          }),
          controller.signal
        );
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new AiServiceError(
            "provider",
            `AI服务返回 ${response.status}，请联系管理员或稍后重试`,
            response.status === 401 || response.status === 403 ? 502 : 503
          );
        }
        return response;
      } catch (error) {
        if (error instanceof AiServiceError) throw error;
        throw new AiServiceError(
          "network",
          controller.signal.aborted
            ? "AI请求已中止或超时"
            : "AI服务连接失败，请稍后重试"
        );
      } finally {
        clearTimeout(headerTimer);
      }
    },
    finish,
  };
}

/** Reject promptly even when an upstream implementation does not settle on abort. */
function abortableProvider<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AiServiceError("network", "AI请求已中止或超时"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Bound response reads as well as requests; do not accept unlimited upstream JSON. */
export async function providerJson(response: Response, signal?: AbortSignal) {
  if (!response.body) throw new AiServiceError("provider", "AI服务响应为空");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (signal?.aborted) throw new AiServiceError("network", "AI请求已中止或超时");
    while (true) {
      const { value, done } = await abortableProvider(reader.read(), signal);
      if (signal?.aborted) throw new AiServiceError("network", "AI请求已中止或超时");
      if (done) break;
      size += value.length;
      if (size > 8 * 1024 * 1024)
        throw new AiServiceError("provider", "AI响应过大，请缩小资料范围");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<
      string,
      unknown
    >;
  } catch (error) {
    cancel();
    if (error instanceof AiServiceError) throw error;
    throw new AiServiceError("provider", "AI服务响应无效或已中断");
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
