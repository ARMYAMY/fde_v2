/**
 * api/lib/llm.ts — 服务端 LLM 代理层（v2.1 新增）
 *
 * 原则：浏览器永不持有 Provider Secret，所有 AI 调用由后端发起。
 * 环境变量：
 *   LLM_API_KEY   — Provider 密钥（必填，未配置时 AI 功能降级为不可用并明确报错）
 *   LLM_BASE_URL  — 默认 https://token.sensetime.com/api
 *   LLM_MODEL     — 默认 senseaudio-s2
 *   LLM_MOCK=1    — 测试模式：不发起真实请求，返回确定性模拟数据
 */
import { z, type ZodType } from "zod";
import { resolveAiConfig } from "../services/aiServiceConfig";
import { providerCall, providerJson } from "../services/aiProvider";
import { AiServiceError } from "../services/aiResources";

export const LLM_CONFIG = {
  baseUrl: process.env.LLM_BASE_URL || "https://token.sensetime.com/api",
  model: process.env.LLM_MODEL || "senseaudio-s2",
  get apiKey() {
    return resolveAiConfig().apiKey;
  },
  get mock() {
    return process.env.LLM_MOCK === "1";
  },
};

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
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
  opts: LlmChatOptions & { timeoutMs: number }
): Promise<string> {
  if (opts.signal?.aborted) throw new LlmError("AI请求已取消", "network", "cancelled");
  let config: ReturnType<typeof resolveAiConfig>;
  try { config = resolveAiConfig(); }
  catch (error) { throw new LlmError(error instanceof AiServiceError ? error.message : "AI配置异常", "config", error instanceof AiServiceError ? error.code : "config"); }
  let call: ReturnType<typeof providerCall>;
  try { call = providerCall(config, "background_text", opts.signal, opts.timeoutMs); }
  catch (error) {
    if (opts.signal?.aborted) throw new LlmError("AI请求已取消", "network", "cancelled");
    throw new LlmError("AI服务繁忙，请稍后重试", "config", error instanceof AiServiceError ? error.code : "busy");
  }

  try {
    const response = await call.fetch("/v1/chat/completions", JSON.stringify({
      model: config.model,
      messages,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 8192,
    }));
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
    return content;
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
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      operation.check();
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
        history.push({
          role: "user",
          content: `你的上一次输出无法解析为要求的 JSON 格式。错误信息：${lastError.message}\n请严格按要求重新输出，只输出 JSON，不要输出任何其他内容。`,
        });
      }
    }
    throw new LlmError(`LLM 输出校验失败（重试 ${maxAttempts} 次）：${lastError?.message}`, "parse");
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
