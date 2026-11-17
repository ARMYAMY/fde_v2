import { randomUUID } from "node:crypto";
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenCalls } from "../../db/openjiuwen-call-schema";

/**
 * openJiuwen（AI 中台）智能体调用集成。
 *
 * 一期最小切口：adviceNarrative（「这单怎么报更稳妥」）试点接入已发布的
 * FDE报价专家 agent。鉴权走 Keycloak client_credentials（服务账号
 * fde-integration），对话走网关 18080 的 agent chat SSE，最终答案取
 * summary_response.content。
 *
 * 实测口径（2026-11-17，详见方案文档 §8.6–§8.9 与 §9）：
 * - token：POST {authBase}/realms/{realm}/protocol/openid-connect/token
 *   grant_type=client_credentials&scope=openid profile email（300s，需含
 *   email_verified claim，网关 oauth2-proxy 硬校验）
 * - chat：POST {gateway}/v1/0/agent-manager/agents/chat/{shortCode}?workspace_id={ws}
 *   Authorization: Bearer、X-Invoke-Mode: PUBLISHED、X-Language: zh-cn、
 *   stream: true，body {"query":"...","files":[]}
 */

/** 集成层错误（降级依据，不透出给用户）。 */
export class OpenJiuwenError extends Error {
  readonly kind: "config" | "auth" | "network" | "protocol" | "agent";
  readonly status?: number;
  /** 降级审计用：失败时也带上本次调用标识与已耗时。 */
  requestId?: string;
  latencyMs?: number;
  constructor(
    message: string,
    kind: OpenJiuwenError["kind"],
    status?: number
  ) {
    super(message);
    this.name = "OpenJiuwenError";
    this.kind = kind;
    this.status = status;
  }
}

export type OpenJiuwenConfig = {
  authBase: string;
  realm: string;
  clientId: string;
  clientSecret: string;
  gateway: string;
  shortCode: string;
  workspaceId: string;
};

/** 一次 agent 调用的结构化结果（含工具调用溯源）。 */
export type OpenJiuwenAgentReply = {
  text: string;
  toolCalls: Array<{ name: string; arguments: string; toolCallId: string }>;
  latencyMs: number;
  requestId: string;
};

const REQUEST_TIMEOUT_MS = 60_000;

function withMs<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new OpenJiuwenError(`openJiuwen 请求超时(${ms}ms)`, "network")), ms);
    p.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });
}

function normalizeBase(raw: string, label: string): string {
  const value = (raw ?? "").trim().replace(/\/$/, "");
  if (!value) throw new OpenJiuwenError(`openJiuwen ${label} 未配置`, "config");
  if (!/^https?:\/\//.test(value)) throw new OpenJiuwenError(`openJiuwen ${label} 必须以 http(s):// 开头`, "config");
  return value;
}

/** 从环境变量解析配置；缺任一项即抛 config 错误（调用方据此走降级）。 */
export function resolveOpenJiuwenConfigFromEnv(source: NodeJS.ProcessEnv): OpenJiuwenConfig {
  return {
    authBase: normalizeBase(source.OPENJIUWEN_AUTH_BASE ?? "", "authBase"),
    realm: (source.OPENJIUWEN_REALM ?? "").trim(),
    clientId: (source.OPENJIUWEN_CLIENT_ID ?? "").trim(),
    clientSecret: (source.OPENJIUWEN_CLIENT_SECRET ?? "").trim(),
    gateway: normalizeBase(source.OPENJIUWEN_GATEWAY ?? "", "gateway"),
    shortCode: (source.OPENJIUWEN_AGENT_SHORT_CODE ?? "").trim(),
    workspaceId: (source.OPENJIUWEN_WORKSPACE_ID ?? "").trim(),
  };
}

export function validateOpenJiuwenConfig(config: OpenJiuwenConfig): void {
  if (!config.realm) throw new OpenJiuwenError("openJiuwen realm 未配置", "config");
  if (!config.clientId) throw new OpenJiuwenError("openJiuwen clientId 未配置", "config");
  if (!config.clientSecret) throw new OpenJiuwenError("openJiuwen clientSecret 未配置", "config");
  if (!config.shortCode) throw new OpenJiuwenError("openJiuwen agent shortCode 未配置", "config");
  if (!config.workspaceId) throw new OpenJiuwenError("openJiuwen workspaceId 未配置", "config");
}

type TokenEntry = { token: string; expiresAt: number };
let cachedToken: TokenEntry | null = null;
const TOKEN_REFRESH_MARGIN_MS = 30_000;

/** 服务账号 token：缓存 + 到期前刷新（300s 有效）。测试可通过注入 reset。 */
export async function fetchOpenJiuwenToken(
  config: OpenJiuwenConfig,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  if (cachedToken && cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return cachedToken.token;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    scope: "openid profile email",
  });
  const response = await withMs(
    fetchImpl(`${config.authBase}/realms/${config.realm}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal,
    }),
    REQUEST_TIMEOUT_MS
  ).catch(error => {
    throw new OpenJiuwenError(
      `openJiuwen token 请求失败: ${(error as Error)?.message ?? String(error)}`,
      "network"
    );
  });
  const payload = (await readJson(response)) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !payload.access_token) {
    throw new OpenJiuwenError(
      `openJiuwen token 获取失败: ${payload.error_description ?? payload.error ?? response.status}`,
      "auth",
      response.status
    );
  }
  cachedToken = {
    token: payload.access_token,
    expiresAt: Date.now() + (typeof payload.expires_in === "number" ? payload.expires_in * 1000 : 240_000),
  };
  return cachedToken.token;
}

/** 注入/清空 token 缓存（测试用）。 */
export function __setCachedToken(entry: TokenEntry | null): void {
  cachedToken = entry;
}

/** 解析 chat SSE：逐行取 data: JSON，聚合 summary_response 与 plugin_start。 */
export function parseOpenJiuwenSse(raw: string): { text: string; toolCalls: OpenJiuwenAgentReply["toolCalls"] } {
  let text = "";
  const toolCalls: OpenJiuwenAgentReply["toolCalls"] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const dataText = trimmed.slice(5).trim();
    if (!dataText || dataText === "[DONE]") continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(dataText) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = event.event;
    if (type === "summary_response" && typeof event.content === "string") {
      text = event.content;
    } else if (type === "plugin_start") {
      const plugin = (event.plugin ?? event.data) as Record<string, unknown> | undefined;
      if (plugin && typeof plugin.name === "string") {
        toolCalls.push({
          name: plugin.name,
          arguments: typeof plugin.arguments === "string" ? plugin.arguments : JSON.stringify(plugin.arguments ?? {}),
          toolCallId: typeof plugin.tool_call_id === "string" ? plugin.tool_call_id : (typeof event.tool_call_id === "string" ? event.tool_call_id : ""),
        });
      }
    } else if (type === "error") {
      throw new OpenJiuwenError(`openJiuwen agent 执行错误: ${JSON.stringify(event).slice(0, 200)}`, "agent");
    }
  }
  if (!text) throw new OpenJiuwenError("openJiuwen SSE 未返回 summary_response", "protocol");
  return { text, toolCalls };
}

/** 审计落库（fire-and-forget）：失败只 warn 不影响主链路；不落 query/回答内容。 */
function auditAgentCall(entry: {
  requestId: string;
  shortCode: string;
  status: "success" | "fallback";
  channel?: string;
  fallbackKind?: string | null;
  toolCount?: number;
  textLength?: number;
  latencyMs: number;
}): void {
  try {
    const db = getSqliteClient();
    migrateOpenJiuwenCalls(db);
    db.prepare(
      `INSERT INTO openjiuwen_agent_calls (request_id, quote_id, contract_id, channel, short_code, status, fallback_kind, tool_count, text_length, latency_ms, created_at_ms)
       VALUES (?, NULL, NULL, COALESCE(?, 'advice_narrative'), ?, ?, ?, ?, ?, ?, ?)`
    ).run(entry.requestId, entry.channel ?? null, entry.shortCode, entry.status, entry.fallbackKind ?? null, entry.toolCount ?? 0, entry.textLength ?? 0, entry.latencyMs, Date.now());
  } catch (error) {
    console.warn(`oj_agent_call audit insert failed: ${(error as Error)?.message ?? String(error)}`);
  }
}

/** 降级审计：由各接入点在 catch 里调用，把 fallback 记入 openjiuwen_agent_calls。 */
export function auditOpenJiuwenFallback(
  error: unknown,
  channel: string,
  context: { requestId?: string; latencyMs?: number; shortCode: string }
): void {
  if (!(error instanceof OpenJiuwenError)) return;
  const requestId = context.requestId ?? error.requestId;
  const latencyMs = context.latencyMs ?? error.latencyMs ?? 0;
  if (!requestId) return;
  auditAgentCall({
    requestId,
    shortCode: context.shortCode,
    status: "fallback",
    channel,
    fallbackKind: error.kind,
    toolCount: 0,
    textLength: 0,
    latencyMs,
  });
}

/** 调用发布态 agent（SSE，取 summary_response）。失败抛 OpenJiuwenError。 */
export async function callOpenJiuwenAgent(
  config: OpenJiuwenConfig,
  query: string,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; token?: string; channel?: string } = {}
): Promise<OpenJiuwenAgentReply> {
  validateOpenJiuwenConfig(config);
  const requestId = randomUUID();
  const started = Date.now();
  const tagError = (error: unknown): unknown => {
    if (error instanceof OpenJiuwenError) {
      error.requestId = requestId;
      error.latencyMs = Date.now() - started;
    }
    return error;
  };
  const token = opts.token ?? await fetchOpenJiuwenToken(config, opts.signal, opts.fetchImpl).catch(error => { throw tagError(error); });
  const url =
    `${config.gateway}/v1/0/agent-manager/agents/chat/${encodeURIComponent(config.shortCode)}` +
    `?workspace_id=${encodeURIComponent(config.workspaceId)}`;
  let response: Response;
  try {
    response = await withMs(
      (opts.fetchImpl ?? fetch)(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Invoke-Mode": "PUBLISHED",
          "X-Language": "zh-cn",
          stream: "true",
          Accept: "text/event-stream, application/json",
        },
        body: JSON.stringify({ query, files: [] }),
        signal: opts.signal,
      }),
      REQUEST_TIMEOUT_MS
    );
  } catch (error) {
    if (error instanceof OpenJiuwenError) throw tagError(error);
    throw tagError(new OpenJiuwenError(`openJiuwen agent 请求失败: ${(error as Error)?.message ?? String(error)}`, "network"));
  }
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw tagError(new OpenJiuwenError(
      `openJiuwen agent 调用失败(${response.status}): ${bodyText.slice(0, 160)}`,
      response.status === 401 || response.status === 403 ? "auth" : "agent",
      response.status
    ));
  }
  // 响应头到达后正文仍可能长时间流式输出，读正文也要受总超时约束
  const raw = await withMs(response.text(), REQUEST_TIMEOUT_MS);
  const parsed = parseOpenJiuwenSse(raw);
  const latencyMs = Date.now() - started;
  // 有界元数据审计：不记 query 内容与回答，只记规模与延迟（console + 落库双通道）
  console.info(
    JSON.stringify({
      event: "oj_agent_call",
      requestId,
      shortCode: config.shortCode,
      toolCount: parsed.toolCalls.length,
      textLength: parsed.text.length,
      latencyMs,
      status: "success",
    })
  );
  auditAgentCall({
    requestId,
    shortCode: config.shortCode,
    status: "success",
    channel: opts.channel,
    toolCount: parsed.toolCalls.length,
    textLength: parsed.text.length,
    latencyMs,
  });
  return { text: parsed.text, toolCalls: parsed.toolCalls, latencyMs, requestId };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}
