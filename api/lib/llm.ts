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
import { DEFAULT_TEXT_BASE_URL, DEFAULT_TEXT_MODEL, textChatEndpoint } from "@contracts/textModel";

export const LLM_CONFIG = {
  baseUrl: process.env.LLM_BASE_URL || DEFAULT_TEXT_BASE_URL,
  model: process.env.LLM_MODEL || DEFAULT_TEXT_MODEL,
  get apiKey() {
    return process.env.LLM_API_KEY || "";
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

  constructor(
    message: string,
    kind: "config" | "network" | "parse" | "provider"
  ) {
    super(message);
    this.kind = kind;
  }
}

async function rawChatCompletion(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number }
): Promise<string> {
  if (!LLM_CONFIG.apiKey) {
    throw new LlmError(
      "LLM_API_KEY 未配置：请在服务器环境变量中配置后重启服务",
      "config"
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3 * 60 * 1000); // 3 分钟超时

  try {
    const response = await fetch(textChatEndpoint(LLM_CONFIG.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LLM_CONFIG.apiKey}`,
      },
      body: JSON.stringify({
        model: LLM_CONFIG.model,
        messages,
        temperature: opts?.temperature ?? 0.3,
        max_tokens: opts?.maxTokens ?? 8192,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      // Provider diagnostics can echo submitted text or authorization details.
      // Keep the actionable HTTP status, never the upstream response body.
      void response.body?.cancel().catch(() => undefined);
      throw new LlmError(`LLM 服务返回 ${response.status}，请稍后重试或联系管理员`, "provider");
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new LlmError("LLM 返回内容为空", "provider");
    }
    return content;
  } catch (error) {
    if (error instanceof LlmError) throw error;
    if (error instanceof SyntaxError) throw new LlmError("LLM 服务返回无效JSON响应", "provider");
    // Arbitrary transport exception text may also contain provider credentials.
    throw new LlmError(controller.signal.aborted
      ? "LLM 网络请求失败：请求超时"
      : "LLM 网络请求失败：连接或响应中断", "network");
  } finally {
    // Receiving headers does not complete the request: bound body reads, too.
    clearTimeout(timer);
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
