import { randomUUID } from "node:crypto";
import { acquireAiSlot, aiActor, AiServiceError } from "./aiResources";

export type AiSnapshot = {
  apiKey: string;
  baseUrl: string;
  model: string;
  audioModel: string;
  audioBaseUrl?: string;
  version: number;
};
export const aiTimeout = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

// Support both legacy host-only URLs and OpenAI-compatible bases ending in /v1.
export function providerEndpoint(baseUrl: string, endpoint: string) {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}${base.endsWith("/v1") ? endpoint.replace(/^\/v1(?=\/)/, "") : endpoint}`;
}

/** Lease covers headers AND body. Call finish only when the body has completed. */
export function providerCall(
  config: AiSnapshot,
  purpose: string,
  signal?: AbortSignal,
  timeoutMs = 3 * 60_000,
  userId = aiActor()
) {
  const release = acquireAiSlot(userId);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(onAbort, timeoutMs);
  const started = Date.now(),
    requestId = randomUUID();
  let finished = false;
  return {
    signal: controller.signal,
    abort: onAbort,
    async fetch(
      endpoint: "/v1/chat/completions" | "/v1/audio/transcriptions",
      body: string | FormData
    ) {
      const headerTimer = setTimeout(
        onAbort,
        Math.min(timeoutMs, aiTimeout("AI_CHAT_IDLE_TIMEOUT_MS", 20 * 60_000))
      );
      try {
        const response = await fetch(providerEndpoint(
          endpoint === "/v1/audio/transcriptions"
            ? config.audioBaseUrl ?? config.baseUrl
            : config.baseUrl, endpoint), {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            ...(typeof body === "string"
              ? { "Content-Type": "application/json" }
              : {}),
          },
          body,
        });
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
    finish(status: string, usage?: unknown) {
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
          model: purpose.includes("audio") ? config.audioModel : config.model,
          started,
          elapsedMs: Date.now() - started,
          status,
          usage: tokens,
        })
      );
    },
  };
}

/** Bound response reads as well as requests; do not accept unlimited upstream JSON. */
export async function providerJson(response: Response) {
  if (!response.body) throw new AiServiceError("provider", "AI服务响应为空");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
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
    await reader.cancel().catch(() => undefined);
    if (error instanceof AiServiceError) throw error;
    throw new AiServiceError("provider", "AI服务响应无效或已中断");
  } finally {
    reader.releaseLock();
  }
}
