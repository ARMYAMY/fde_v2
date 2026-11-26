/**
 * api/lib/llm.ts — 服务端 LLM 代理层（v2.1 新增）
 *
 * 原则：浏览器永不持有 Provider Secret，所有 AI 调用由后端发起。
 * 环境变量：
 *   LLM_API_KEY   — Provider 密钥（必填，未配置时 AI 功能降级为不可用并明确报错）
 *   LLM_BASE_URL  — 默认 https://token.sensetime.com/api
 *   LLM_MODEL     — 默认 qwen3.8-27b
 *   LLM_MOCK=1    — 测试模式：不发起真实请求，返回确定性模拟数据
 */
import { z, type ZodType } from "zod";
import { resolveAiConfig } from "../services/aiServiceConfig";
import { providerJson, thinkingParams } from "../services/aiProvider";
import { openAiCall } from "../services/aiFallback";
import { AiServiceError } from "../services/aiResources";
import { reportAiFirstToken, reportAiText } from "../services/aiTaskProgress";

/** 与 aiProvider 同名配置读取保持一致：env 优先，缺省回退。 */
const aiTimeout = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const LLM_CONFIG = {
  baseUrl: process.env.LLM_BASE_URL || "https://token.sensetime.com/api",
  model: process.env.LLM_MODEL || "qwen3.8-27b",
  get apiKey() {
    return resolveAiConfig().apiKey;
  },
  get mock() {
    return process.env.LLM_MOCK === "1";
  },
};

/** OpenAI 兼容多模态内容：文本片段或 data URL 图片。 */
export type ChatContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatContentPart[];
}

/** 把多模态消息压平成可搜索/断言的文本（图片部分忽略）。 */
export function chatMessageText(message: ChatMessage): string {
  return typeof message.content === "string"
    ? message.content
    : message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
}

export class LlmError extends Error {
  public readonly kind: "config" | "network" | "parse" | "provider";
  public readonly resourceCode?: string;

  constructor(
    message: string,
    kind: "config" | "network" | "parse" | "provider",
    resourceCode?: string,
  ) {
    super(message);
    this.kind = kind;
    this.resourceCode = resourceCode;
  }
}

export interface LlmOperationOptions {
  signal?: AbortSignal;
  /** Wall-clock budget for the entire operation, including all retries. */
  operationTimeoutMs?: number;
  /** 触发人（供中台调用审计落库；不参与模型请求）。 */
  actor?: { id: number; username: string };
}

export interface LlmChatOptions extends LlmOperationOptions {
  temperature?: number;
  maxTokens?: number;
}

/** One deadline and one cancellation scope survive every retry. */
function llmOperation(opts?: LlmOperationOptions) {
  const budget = opts?.operationTimeoutMs ?? 180_000;
  if (!Number.isFinite(budget)) throw new LlmError("AI操作时间预算无效", "config");
  const deadline = Date.now() + Math.max(0, budget);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const check = () => {
    if (opts?.signal?.aborted) {
      const error = new LlmError("AI请求已取消，原内容未修改", "network", "cancelled");
      error.name = "AbortError";
      throw error;
    }
    if (controller.signal.aborted || Date.now() >= deadline) {
      throw new LlmError("AI操作超时，请重试或手动修改", "network", "timeout");
    }
  };
  opts?.signal?.addEventListener("abort", onAbort, { once: true });
  if (opts?.signal?.aborted || budget <= 0) controller.abort();
  const timer = setTimeout(onAbort, Math.min(Math.max(0, budget), 2_147_483_647));
  return {
    signal: controller.signal,
    check,
    remainingMs: () => Math.max(1, deadline - Date.now()),
    async wait<T>(pending: Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const aborted = () => {
          try { check(); } catch (error) { reject(error); }
        };
        controller.signal.addEventListener("abort", aborted, { once: true });
        if (controller.signal.aborted) aborted();
        pending.then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", aborted));
      });
    },
    dispose() {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
    },
  };
}

async function rawChatCompletion(
  messages: ChatMessage[],
  opts: LlmChatOptions & { timeoutMs: number; visibleText?: boolean }
): Promise<string> {
  if (opts.signal?.aborted) throw new LlmError("AI请求已取消", "network", "cancelled");
  // 首选连接/首选模型不通时按链路切到兜底模型、再切兜底连接；
  // 下游一旦开始出片就不再切换（见 aiFallback 注释）。
  let opened: Awaited<ReturnType<typeof openAiCall>>;
  try {
    opened = await openAiCall(
      "background_text",
      { signal: opts.signal, timeoutMs: opts.timeoutMs },
      (config, call) =>
        call.fetch(
          "/v1/chat/completions",
          JSON.stringify({
            model: config.model,
            messages,
            temperature: opts.temperature ?? 0.3,
            max_tokens: opts.maxTokens ?? 8192,
            // 流式返回：网关/代理对“连接已建立但长时间无字节”的非流式请求会主动掐断
            // （实测 60–75s 必断）；流式持续出片可保活，同时让首片到达即可判定通道健康。
            // 上游不支持流式时按非流式响应回退解析（content-type 判别）。
            stream: true,
            ...thinkingParams(config),
          })
        )
    );
  } catch (error) {
    if (opts.signal?.aborted) throw new LlmError("AI请求已取消", "network", "cancelled");
    if (error instanceof AiServiceError) {
      if (error.code === "config")
        throw new LlmError(error.message, "config", error.code);
      if (error.code !== "network" && error.code !== "provider")
        throw new LlmError("AI服务繁忙，请稍后重试", "config", error.code);
      throw new LlmError(
        error.code === "network" ? "LLM 网络请求失败：连接或响应中断" : error.message,
        error.code === "network" ? "network" : "provider"
      );
    }
    // 走到这里只可能是链路/连接表解析失败（传输异常都是 AiServiceError），按配置错误报。
    throw new LlmError("AI配置异常", "config", "config");
  }
  const { call, response } = opened;

  try {
    const isSse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
    if (!isSse) {
      const data = (await providerJson(response, call.signal)) as {
        choices?: { message?: { content?: string } }[];
        usage?: unknown;
      } | null;
      if (call.signal.aborted) throw new LlmError("AI请求已取消或超时", "network");
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new LlmError("LLM 返回内容为空", "provider");
      }
      call.finish("success", data?.usage);
      reportAiFirstToken();
      if (opts.visibleText) reportAiText(content, true);
      return content;
    }
    const result = await readStreamedCompletion(response, call.signal, opts.visibleText);
    if (call.signal.aborted) throw new LlmError("AI请求已取消或超时", "network");
    if (typeof result.content !== "string" || !result.content.trim()) {
      throw new LlmError("LLM 返回内容为空", "provider");
    }
    call.finish("success", result.usage);
    return result.content;
  } catch (error) {
    if (call.signal.aborted) throw new LlmError("LLM 网络请求失败：请求已取消或超时", "network", opts.signal?.aborted ? "cancelled" : "timeout");
    if (error instanceof LlmError) throw error;
    if (error instanceof AiServiceError) throw new LlmError(
      error.code === "network" ? "LLM 网络请求失败：连接或响应中断"
        : error.message === "AI服务响应无效或已中断" ? "LLM 服务返回无效JSON响应" : error.message,
      error.code === "network" ? "network" : "provider"
    );
    // Arbitrary transport exception text may also contain provider credentials.
    throw new LlmError("LLM 网络请求失败：连接或响应中断", "network");
  } finally {
    // Receiving headers does not complete the request: bound body reads, too.
    call.finish("failed");
    call.abort();
  }
}

/**
 * 读取流式 chat completion（SSE）。拼回完整 content；usage 只接受末尾
 * 累计块（OpenAI 兼容：finish_reason 块带 usage 时优先）。分片间静默超过
 * idleTimeoutMs 判死（默认 60s）：流式下每个分片都证明通道健康，静默即断流。
 */
async function readStreamedCompletion(
  response: Response,
  signal?: AbortSignal,
  visibleText = false
): Promise<{ content: string; usage?: unknown }> {
  if (!response.body) throw new LlmError("AI服务响应为空", "provider");
  const idleTimeoutMs = aiTimeout("AI_STREAM_IDLE_TIMEOUT_MS", 60_000);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let usage: unknown;
  let finished = false;
  let lengthTruncated = false;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  const failStream = (message: string) => {
    cancel();
    throw new LlmError(message, "provider");
  };
  try {
    while (true) {
      const chunk = await abortableStreamRead(
        reader.read(),
        signal,
        idleTimeoutMs
      );
      if (signal?.aborted) throw new LlmError("AI请求已取消或超时", "network");
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, boundary).trimEnd();
        buffer = buffer.slice(boundary + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") { finished = true; continue; }
        try {
          const event = JSON.parse(payload) as {
            choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
            usage?: unknown;
          };
          const delta = event.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            if (!content) reportAiFirstToken();
            content += delta;
            if (visibleText) reportAiText(delta);
          }
          if (event.usage != null) usage = event.usage;
          // finish_reason 兼容两种位置：块级（OpenAI 规范，在 choices[0]）与事件级（部分网关平铺）。
          const finishReason = event.choices?.[0]?.finish_reason ?? (event as { finish_reason?: string | null }).finish_reason ?? null;
          if (finishReason) finished = true;
          // length 截断 = 输出被 max_tokens 切断，JSON 必不完整：显式报因，别让 ZodError 顶包。
          if (finishReason === "length") lengthTruncated = true;
        } catch {
          // 上游偶发非 JSON 心跳/注释行：忽略该行，不中断整条流。
        }
      }
    }
    // 流自然结束但没看到 [DONE]/finish_reason，且没有任何内容 → 判无效响应。
    if (!content.trim() && !finished) failStream("LLM 服务返回无效JSON响应");
    if (lengthTruncated) throw new LlmError("AI 输出被长度上限截断，请精简需求或拆分估算", "provider");
    if (visibleText) reportAiText(content, true);
    return { content, usage };
  } catch (error) {
    if (signal?.aborted) throw new LlmError("AI请求已取消或超时", "network");
    if (error instanceof LlmError) throw error;
    throw new LlmError("AI服务连接中断，请稍后重试", "network");
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/** 单次 read 附加空闲超时：流式断流必须快速失败，而不是陪挂到总预算结束。 */
function abortableStreamRead<T>(read: Promise<{ done: boolean; value: T }>, signal: AbortSignal | undefined, idleTimeoutMs: number): Promise<{ done: boolean; value: T }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new LlmError("AI服务响应中断（流式分片超时）", "network"));
    }, idleTimeoutMs);
    const onAbort = () => {
      cleanup();
      reject(new LlmError("AI请求已取消或超时", "network"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) { cleanup(); onAbort(); return; }
    read.then(resolve, reject).finally(cleanup);
  });
}

/** 从 AI 输出中提取 JSON（容忍 ```json 代码块和前后杂文本） */
function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[{[]/);
  if (start === -1) throw new LlmError("AI 输出中未找到 JSON", "parse");
  // 从首个 { 或 [ 开始，找最后一个匹配的 } 或 ]
  const open = candidate[start];
  const close = open === "{" ? "}" : "]";
  const end = candidate.lastIndexOf(close);
  if (end <= start) throw new LlmError("AI 输出 JSON 不完整", "parse");
  return candidate.slice(start, end + 1);
}

/**
 * 调用 LLM 并用 Zod Schema 校验输出。
 * 失败时把校验错误反馈给模型重试（最多 maxAttempts 次）。
 * LLM_MOCK=1 时走 mockProvider。
 */
export async function chatJson<T>(
  messages: ChatMessage[],
  schema: ZodType<T>,
  opts?: LlmChatOptions & { maxAttempts?: number }
): Promise<T> {
  const operation = llmOperation(opts);
  try {
    operation.check();
    const maxAttempts = opts?.maxAttempts ?? 2;
    if (LLM_CONFIG.mock) {
      const { mockChatJson } = await operation.wait(import("./llmMock"));
      operation.check();
      const result = await operation.wait(Promise.resolve(mockChatJson(messages, schema)));
      operation.check();
      return result;
    }

    let lastError: Error | null = null;
    const history = [...messages];
    /** 单次尝试超过该耗时后失败不再重试：长输出重试只会把等待翻倍，并再次撞上超时预算。 */
    const slowAttemptMs = Number(process.env.LLM_RETRY_SLOW_ATTEMPT_MS) || 30_000;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      operation.check();
      const attemptStarted = Date.now();
      try {
        const raw = await operation.wait(rawChatCompletion(history, {
          ...opts,
          signal: operation.signal,
          timeoutMs: operation.remainingMs(),
        }));
        operation.check();
        const parsed: unknown = JSON.parse(extractJson(raw));
        const result = schema.parse(parsed);
        operation.check();
        return result;
      } catch (err) {
        // A cancelled/expired operation must never launch a repair attempt.
        operation.check();
        lastError = err instanceof Error ? err : new Error(String(err));
        if (err instanceof LlmError && (err.kind === "config" || err.kind === "network")) throw err;
        // 上游明确异常（5xx/截断）不重试；瞬时空响应/解析失败保留一次修复机会。
        if (err instanceof LlmError && err.kind === "provider" && /返回 \d{3}|长度上限截断/.test(err.message)) throw err;
        // 已经花了几十秒才失败（断流/慢校验失败），剩余预算不够再跑一轮，直接报真实原因。
        if (Date.now() - attemptStarted >= slowAttemptMs) throw err;
        history.push({
          role: "user",
          content: `你的上一次输出无法解析为要求的 JSON 格式。错误信息：${lastError.message}\n请严格按要求重新输出，只输出 JSON，不要输出任何其他内容。`,
        });
      }
    }
    // 保留真实错误类型（provider 5xx / ZodError / SyntaxError），避免统一包装成"校验失败"误导用户。
    throw lastError ?? new LlmError(`LLM 输出校验失败（重试 ${maxAttempts} 次）`, "parse");
  } finally {
    operation.dispose();
  }
}

/** 纯文本对话（简报等自由文本场景） */
export async function chatText(
  messages: ChatMessage[],
  opts?: LlmChatOptions
): Promise<string> {
  const operation = llmOperation(opts);
  try {
    operation.check();
    let result: string;
    if (LLM_CONFIG.mock) {
      const { mockChatText } = await operation.wait(import("./llmMock"));
      operation.check();
      result = await operation.wait(Promise.resolve(mockChatText(messages)));
    } else {
      result = await operation.wait(rawChatCompletion(messages, {
        ...opts,
        visibleText: true,
        signal: operation.signal,
        timeoutMs: operation.remainingMs(),
      }));
    }
    operation.check();
    return result;
  } catch (error) {
    operation.check();
    throw error;
  } finally {
    operation.dispose();
  }
}

export { z };
