/**
 * api/lib/llm.ts — 服务端 LLM 代理层（v2.1 新增）
 *
 * 原则：浏览器永不持有 Provider Secret，所有 AI 调用由后端发起。
 * 环境变量：
 *   LLM_API_KEY   — Provider 密钥（必填，未配置时 AI 功能降级为不可用并明确报错）
 *   LLM_BASE_URL  — 默认 https://token.sensetime.com/api/v1
 *   LLM_MODEL     — 默认 sensenova-6.8-flash
 *   LLM_MOCK=1    — 测试模式：不发起真实请求，返回确定性模拟数据
 */
import { z, type ZodType } from "zod";
import { aiDefaults, resolveAiConfig } from "../services/aiServiceConfig";
import { providerCall } from "../services/aiProvider";
import { AiServiceError } from "../services/aiResources";

export const LLM_CONFIG = {
  get baseUrl() { return aiDefaults().baseUrl; },
  get model() { return aiDefaults().model; },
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

async function rawChatCompletion(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number }
): Promise<string> {
  let config: ReturnType<typeof resolveAiConfig>;
  try { config = resolveAiConfig(); }
  catch (error) { throw new LlmError(error instanceof AiServiceError ? error.message : "AI配置异常", "config", error instanceof AiServiceError ? error.code : "config"); }
  let call: ReturnType<typeof providerCall>;
  try { call = providerCall(config, "background_text"); }
  catch { throw new LlmError("AI服务繁忙，请稍后重试", "config", "busy"); }
  const controller = { signal: call.signal };

  try {
    const response = await call.fetch("/v1/chat/completions", JSON.stringify({
        model: config.model,
        messages,
        temperature: opts?.temperature ?? 0.3,
        max_tokens: opts?.maxTokens ?? 8192,
      }));
    if (!response.ok) {
      // Provider diagnostics can echo submitted text or authorization details.
      // Keep the actionable HTTP status, never the upstream response body.
      void response.body?.cancel().catch(() => undefined);
      throw new LlmError(`LLM 服务返回 ${response.status}，请稍后重试或联系管理员`, "provider");
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: unknown;
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new LlmError("LLM 返回内容为空", "provider");
    }
    call.finish("success", data?.usage);
    return content;
  } catch (error) {
    if (error instanceof LlmError) throw error;
    if (error instanceof AiServiceError) throw new LlmError(error.code === "network"
      ? (controller.signal.aborted ? "LLM 网络请求失败：请求超时" : "LLM 网络请求失败：连接或响应中断")
      : error.message, error.code === "network" ? "network" : "provider");
    if (error instanceof SyntaxError) throw new LlmError("LLM 服务返回无效JSON响应", "provider");
    // Arbitrary transport exception text may also contain provider credentials.
    throw new LlmError(controller.signal.aborted
      ? "LLM 网络请求失败：请求超时"
      : "LLM 网络请求失败：连接或响应中断", "network");
  } finally {
    // Receiving headers does not complete the request: bound body reads, too.
    call.abort(); call.finish("failed");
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
  opts?: { temperature?: number; maxTokens?: number; maxAttempts?: number }
): Promise<T> {
  const maxAttempts = opts?.maxAttempts ?? 2;

  if (LLM_CONFIG.mock) {
    const { mockChatJson } = await import("./llmMock");
    return mockChatJson(messages, schema);
  }

  let lastError: Error | null = null;
  const history = [...messages];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const raw = await rawChatCompletion(history, opts);
      const jsonText = extractJson(raw);
      const parsed: unknown = JSON.parse(jsonText);
      return schema.parse(parsed);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // 配置/网络类错误不重试
      if (err instanceof LlmError && (err.kind === "config" || err.kind === "network")) {
        throw err;
      }
      // 解析/校验失败：把错误反馈给模型让其修正
      history.push({
        role: "user",
        content: `你的上一次输出无法解析为要求的 JSON 格式。错误信息：${lastError.message}\n请严格按要求重新输出，只输出 JSON，不要输出任何其他内容。`,
      });
    }
  }
  throw new LlmError(`LLM 输出校验失败（重试 ${maxAttempts} 次）：${lastError?.message}`, "parse");
}

/** 纯文本对话（简报等自由文本场景） */
export async function chatText(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number }
): Promise<string> {
  if (LLM_CONFIG.mock) {
    const { mockChatText } = await import("./llmMock");
    return mockChatText(messages);
  }
  return rawChatCompletion(messages, opts);
}

export { z };
