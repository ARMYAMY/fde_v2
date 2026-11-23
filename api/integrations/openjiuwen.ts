import { createHash, randomUUID } from "node:crypto";
import { acquireAiSlot } from "../services/aiResources";
import { reportAiFirstToken, reportAiText } from "../services/aiTaskProgress";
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
  timedOut = false;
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

function withMs<T>(p: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      // 超时清理回调失败不应阻断超时拒绝
      try { onTimeout?.(); } catch { /* 忽略清理异常 */ }
      reject(new OpenJiuwenError(`openJiuwen 请求超时(${ms}ms)`, "network"));
    }, ms);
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

type TokenEntry = { token: string; expiresAt: number; configKey?: string };
let cachedToken: TokenEntry | null = null;
const pendingTokens = new Map<string, Promise<string>>();
const TOKEN_REFRESH_MARGIN_MS = 30_000;

function waitForToken(pending: Promise<string>, signal?: AbortSignal): Promise<string> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new OpenJiuwenError("openJiuwen 认证已取消", "network"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** 服务账号 token：缓存 + 到期前刷新（300s 有效）。测试可通过注入 reset。 */
export async function fetchOpenJiuwenToken(
  config: OpenJiuwenConfig,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  if (signal?.aborted) throw new OpenJiuwenError("openJiuwen 认证已取消", "network");
  const configKey = createHash("sha256").update(JSON.stringify([config.authBase, config.realm, config.clientId, config.clientSecret, config.gateway])).digest("hex");
  if (cachedToken && (cachedToken.configKey === configKey || cachedToken.configKey === undefined) && cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) return cachedToken.token;
  const existing = pendingTokens.get(configKey);
  if (existing) return waitForToken(existing, signal);
  const pending = Promise.resolve().then(async () => {
    try {
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: "openid profile email",
      });
      const response = await withMs(
        fetchImpl(`${config.authBase}/realms/${encodeURIComponent(config.realm)}/protocol/openid-connect/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
        REQUEST_TIMEOUT_MS
      ).catch(() => { throw new OpenJiuwenError("openJiuwen 认证服务连接失败或超时", "network"); });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new OpenJiuwenError(`openJiuwen 认证失败 (HTTP ${response.status})`, "auth", response.status);
      }
      const payload = (await withMs(readJson(response), REQUEST_TIMEOUT_MS, () => void response.body?.cancel().catch(() => {}))) as { access_token?: unknown; expires_in?: unknown } | null;
      if (!payload || typeof payload.access_token !== "string" || !payload.access_token) {
        throw new OpenJiuwenError(
          "openJiuwen 认证服务未返回有效令牌",
          "protocol",
          response.status
        );
      }
      const entry = {
        token: payload.access_token,
        configKey,
        expiresAt: Date.now() + (typeof payload.expires_in === "number" ? payload.expires_in * 1000 : 240_000),
      };
      if (pendingTokens.get(configKey) === pending) cachedToken = entry;
      return entry.token;
    } finally {
      if (pendingTokens.get(configKey) === pending) pendingTokens.delete(configKey);
    }
  });
  pendingTokens.set(configKey, pending);
  return waitForToken(pending, signal);
}

/** 注入/清空 token 缓存（测试用）。 */
export function __setCachedToken(entry: TokenEntry | null): void {
  cachedToken = entry;
  pendingTokens.clear();
}

/** 读取当前内存中的 token 缓存（测试与排障用）。 */
export function __getCachedToken(): TokenEntry | null {
  return cachedToken;
}

/** 主动失效内存中的 token 缓存（401/403 触发自愈，避免沿用失效 token）。 */
export function invalidateCachedToken(token: string): void {
  if (cachedToken?.token === token) cachedToken = null;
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
      throw new OpenJiuwenError("openJiuwen 智能体执行失败", "agent");
    }
  }
  if (!text) throw new OpenJiuwenError("openJiuwen SSE 未返回 summary_response", "protocol");
  return { text, toolCalls };
}

function parseOpenJiuwenWorkflowSse(lines: string[]): OpenJiuwenAgentReply["text"] {
  let endMessage: unknown;
  for (const line of lines) {
    const event = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
    const data = event.data as { node_type?: string; origin?: unknown; summary?: unknown; status?: { code?: number }; outputs?: { responseContent?: unknown }; should_interrupt?: boolean; answer?: unknown; origin_answer?: unknown } | undefined;
    if (event.event === "error" || event.event === "exception") throw new OpenJiuwenError("openJiuwen 工作流执行失败", "agent");
    if (event.event === "message" && data?.node_type === "End") endMessage = data.origin ?? data.summary ?? endMessage;
    if (event.event !== "workflow_finished") continue;
    if (data?.should_interrupt || (data?.status != null && data.status.code !== 0)) {
      throw new OpenJiuwenError("openJiuwen 工作流未成功结束", "agent");
    }
    // 历史发布端只发送 answer/origin_answer，无 status；要求已收到结束节点输出，排除中断和中间节点。
    const value = data?.status ? data.outputs?.responseContent ?? endMessage
      : endMessage == null ? null : data?.origin_answer ?? data?.answer ?? endMessage;
    if (typeof value === "string" && value.trim()) return value;
    if (value && typeof value === "object" && !Array.isArray(value)) return JSON.stringify(value);
  }
  throw new OpenJiuwenError("openJiuwen 工作流未返回最终输出", "protocol");
}

/** 审计落库（fire-and-forget）：失败只 warn 不影响主链路；不落 query/回答内容。 */
/** 一次调用的上下文快照：谁、从哪、为哪张单；只存编号与摘要，不存正文金额。 */
export type AgentCallContext = {
  userId?: number | null;
  username?: string | null;
  originLabel?: string | null;
  quoteId?: number | null;
  quoteNo?: string | null;
  contractId?: number | null;
  contractNo?: string | null;
  queryBrief?: string | null;
};

function auditAgentCall(entry: {
  requestId: string;
  shortCode: string;
  status: "success" | "fallback";
  channel?: string;
  fallbackKind?: string | null;
  toolCount?: number;
  textLength?: number;
  latencyMs: number;
  context?: AgentCallContext;
  errorBrief?: string | null;
  /** runtime=真实调用；test=单测/联调写入。 */
  source?: "runtime" | "test";
}): void {
  // 单测默认不写审计，避免测试噪声混进真实调用流；联调测试通过 OPENJIUWEN_AUDIT_TEST=1 打开并标 source=test。
  const isTest = process.env.NODE_ENV === "test";
  if (isTest && process.env.OPENJIUWEN_AUDIT_TEST !== "1") return;
  try {
    const db = getSqliteClient();
    migrateOpenJiuwenCalls(db);
    db.prepare(
      `INSERT INTO openjiuwen_agent_calls (request_id, quote_id, contract_id, channel, short_code, status, fallback_kind, tool_count, text_length, latency_ms, created_at_ms, user_id, username, origin_label, quote_no, contract_no, error_brief, query_brief, source)
       VALUES (?, ?, ?, COALESCE(?, 'advice_narrative'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.requestId,
      entry.context?.quoteId ?? null,
      entry.context?.contractId ?? null,
      entry.channel ?? null,
      entry.shortCode,
      entry.status,
      entry.fallbackKind ?? null,
      entry.toolCount ?? 0,
      entry.textLength ?? 0,
      entry.latencyMs,
      Date.now(),
      entry.context?.userId ?? null,
      entry.context?.username ?? null,
      entry.context?.originLabel ?? null,
      entry.context?.quoteNo ?? null,
      entry.context?.contractNo ?? null,
      entry.errorBrief ?? null,
      null,
      entry.source ?? (isTest ? "test" : "runtime"),
    );
  } catch {
    console.warn("oj_agent_call audit insert failed");
  }
}

/** 把错误细分到连接/超时/工作流输出，审计面板才能区分“网络错误”的具体原因。 */
function describeOpenJiuwenError(error: OpenJiuwenError): string {
  const message = error.message;
  const detail = /连接失败|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed/iu.test(message)
    ? "connect"
    : /超时|timed? ?out/iu.test(message)
      ? "timeout"
      : /INVALID_WORKFLOW_OUTPUT/iu.test(message)
        ? "workflow_output"
        : null;
  return `${error.kind}${detail ? `:${detail}` : ""}${Number.isInteger(error.status) ? ` (HTTP ${error.status})` : ""}`;
}

/** 降级审计：由各接入点在 catch 里调用，把 fallback 记入 openjiuwen_agent_calls。 */
export function auditOpenJiuwenFallback(
  error: unknown,
  channel: string,
  context: { requestId?: string; latencyMs?: number; shortCode: string } & AgentCallContext
): void {
  if (!(error instanceof OpenJiuwenError)) return;
  const requestId = context.requestId ?? error.requestId;
  const latencyMs = context.latencyMs ?? error.latencyMs ?? 0;
  if (!requestId) return;
  const reason = error.timedOut || error.status === 408 || error.status === 504 ? "timeout" : error.kind;
  auditAgentCall({
    requestId,
    shortCode: context.shortCode,
    status: "fallback",
    channel,
    fallbackKind: reason,
    toolCount: 0,
    textLength: 0,
    latencyMs,
    context,
    errorBrief: describeOpenJiuwenError(error),
  });
}

/** 流式进度过滤：把模型原始流改写成可安全展示的文本（例如只提取 JSON 的 reply 字段）。 */
export type AgentProgressFilter = { feed: (chunk: string) => string; final: (text: string) => string };

/** 调用发布态 agent（SSE，取 summary_response）。失败抛 OpenJiuwenError。 */
type AgentCallOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch; token?: string; channel?: string; operationTimeoutMs?: number; context?: AgentCallContext; query?: string; progressFilter?: AgentProgressFilter; targetKind?: "agent" | "workflow"; deferAudit?: boolean; _isRetry?: boolean; longTermMemory?: { enable_extract: boolean; enable_retrieve: boolean; memory_repo_id: string } };

/** 由业务校验后记录终态，避免同一次请求先成功、后降级。 */
export function auditOpenJiuwenEstimateResult(reply: OpenJiuwenAgentReply, context: AgentCallContext & { shortCode: string }, outcome: "estimate_ready" | "needs_clarification") {
  auditOpenJiuwenValidatedResult(reply, "quoteEstimate", context, outcome);
}

export function auditOpenJiuwenValidatedResult(reply: OpenJiuwenAgentReply, channel: string, context: AgentCallContext & { shortCode: string }, outcome?: "estimate_ready" | "needs_clarification") {
  auditAgentCall({ requestId: reply.requestId, shortCode: context.shortCode, status: "success", channel,
    toolCount: reply.toolCalls.length, textLength: reply.text.length, latencyMs: reply.latencyMs, context, errorBrief: outcome });
}

export function auditOpenJiuwenFallbackOutcome(requestId: string | undefined, outcome: "model_ready" | "model_failed" | "rules_ready" | "user_confirmed" | "user_declined" | "choice_expired") {
  if (!requestId || (process.env.NODE_ENV === "test" && process.env.OPENJIUWEN_AUDIT_TEST !== "1")) return;
  try {
    getSqliteClient().prepare("UPDATE openjiuwen_agent_calls SET error_brief = COALESCE(error_brief, '') || '|' || ? WHERE request_id = ? AND status = 'fallback'")
      .run(outcome, requestId);
  } catch {
    console.warn("oj_agent_call fallback outcome update failed");
  }
}

export async function callOpenJiuwenAgent(config: OpenJiuwenConfig, query: string, opts: AgentCallOptions = {}): Promise<OpenJiuwenAgentReply> {
  if (opts.signal?.aborted) throw new OpenJiuwenError("openJiuwen 请求已取消", "network");
  validateOpenJiuwenConfig(config);
  const controller = new AbortController();
  const requestId = randomUUID();
  const started = Date.now();
  const release = acquireAiSlot();
  const budget = Math.min(opts.operationTimeoutMs ?? REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS);
  const forward = () => controller.abort();
  opts.signal?.addEventListener("abort", forward, { once: true });
  if (opts.signal?.aborted) controller.abort();
  const timer = setTimeout(forward, Math.max(1, budget));
  let abortListener = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    abortListener = () => {
      const error = new OpenJiuwenError(opts.signal?.aborted ? "openJiuwen 请求已取消" : "openJiuwen 请求超时", "network");
      error.timedOut = !opts.signal?.aborted;
      error.requestId = requestId; error.latencyMs = Date.now() - started; reject(error);
    };
    controller.signal.addEventListener("abort", abortListener, { once: true });
    if (controller.signal.aborted) abortListener();
  });
  try {
    if (controller.signal.aborted) return await aborted;
    return await Promise.race([callAgentInner(config, query, { ...opts, requestId, signal: controller.signal }), aborted]);
  } finally {
    clearTimeout(timer); opts.signal?.removeEventListener("abort", forward);
    controller.signal.removeEventListener("abort", abortListener); release();
  }
}

async function readAgentStream(response: Response, signal?: AbortSignal, progress?: AgentProgressFilter, workflow = false) {
  if (!response.body) throw new OpenJiuwenError("openJiuwen 响应为空", "protocol");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", size = 0, first = true;
  const finalLines: string[] = [];
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", stop, { once: true });
  const consume = (line: string) => {
    const text = line.trim();
    if (!text.startsWith("data:")) return;
    let event: Record<string, unknown>;
    try { event = JSON.parse(text.slice(5).trim()) as Record<string, unknown>; } catch { return; }
    if (!event || typeof event !== "object") return;
    if (workflow) {
      const data = event.data as { node_type?: string } | undefined;
      if (["workflow_finished", "error", "exception"].includes(String(event.event)) ||
          (event.event === "message" && data?.node_type === "End")) finalLines.push(text);
      return;
    }
    if (event.event === "message" && typeof event.content === "string" && event.content) {
      if (first) { reportAiFirstToken(); first = false; }
      // 有过滤器时只把安全可展示的增量写进进度；原始 JSON/工具轨迹不落库。
      const visible = progress ? progress.feed(event.content) : event.content;
      if (visible) reportAiText(visible);
    }
    // Reasoning streams, tool arguments and internal traces are never surfaced to the browser.
    if (["summary_response", "plugin_start", "error"].includes(String(event.event))) finalLines.push(text);
  };
  try {
    while (true) {
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2 * 1024 * 1024) throw new OpenJiuwenError("openJiuwen 响应超过限制", "protocol");
      buffer += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) { consume(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
    }
    buffer += decoder.decode(); if (buffer.trim()) consume(buffer);
    const parsed = workflow ? { text: parseOpenJiuwenWorkflowSse(finalLines), toolCalls: [] } : parseOpenJiuwenSse(finalLines.join("\n"));
    if (first) reportAiFirstToken();
    // 过滤器：用完整回答校正进度正文；提取失败（空）时保留已展示的增量，避免正文突然清空。
    if (progress) {
      const full = progress.final(parsed.text);
      if (full) reportAiText(full, true);
    } else reportAiText(parsed.text, true);
    return parsed;
  } finally { signal?.removeEventListener("abort", stop); stop(); reader.releaseLock(); }
}

async function callAgentInner(
  config: OpenJiuwenConfig,
  query: string,
  opts: AgentCallOptions & { requestId?: string } = {}
): Promise<OpenJiuwenAgentReply> {
  validateOpenJiuwenConfig(config);
  const requestId = opts.requestId ?? randomUUID();
  const started = Date.now();
  const tagError = (error: unknown): unknown => {
    if (error instanceof OpenJiuwenError) {
      error.requestId = requestId;
      error.latencyMs = Date.now() - started;
    }
    return error;
  };
  const token = opts.token ?? await fetchOpenJiuwenToken(config, opts.signal, opts.fetchImpl).catch(error => { throw tagError(error); });
  const workflow = opts.targetKind === "workflow";
  const code = encodeURIComponent(config.shortCode);
  const route = workflow ? `workflows/chat/${code}/conversations/${encodeURIComponent(requestId)}` : `agents/chat/${code}`;
  const url = `${config.gateway}/v1/0/agent-manager/${route}?workspace_id=${encodeURIComponent(config.workspaceId)}`;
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
        body: JSON.stringify(workflow ? { inputs: { query } } : { query, files: [], ...(opts.longTermMemory ? { long_term_memory: opts.longTermMemory } : {}) }),
        redirect: "error",
        signal: opts.signal,
      }),
      REQUEST_TIMEOUT_MS
    );
  } catch (error) {
    if (error instanceof OpenJiuwenError) throw tagError(error);
    throw tagError(new OpenJiuwenError("openJiuwen 智能体连接失败或超时", "network"));
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if ((response.status === 401 || response.status === 403) && !opts._isRetry) {
      invalidateCachedToken(token);
      const freshToken = await fetchOpenJiuwenToken(config, opts.signal, opts.fetchImpl).catch(() => null);
      if (freshToken) {
        return callAgentInner(config, query, { ...opts, token: freshToken, _isRetry: true });
      }
    }
    if (response.status === 401 || response.status === 403) {
      invalidateCachedToken(token);
    }
    throw tagError(new OpenJiuwenError(
      `openJiuwen 智能体调用失败 (HTTP ${response.status})`,
      response.status === 401 || response.status === 403 ? "auth" : "agent",
      response.status
    ));
  }
  // 响应头到达后正文仍可能长时间流式输出，读正文也要受总超时约束
  const parsed = await readAgentStream(response, opts.signal, opts.progressFilter, workflow).catch(error => { throw tagError(error); });
  const latencyMs = Date.now() - started;
  if (opts.deferAudit) return { text: parsed.text, toolCalls: parsed.toolCalls, latencyMs, requestId };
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
    context: opts.context,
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

// —— Agent 目录（Agent 中台 → 本地设置页）——

/** 中台 Agent 目录项：名称、状态与已发布渠道短码。 */
export type OpenJiuwenPlatformAgent = {
  agentId: string;
  name: string;
  description: string;
  status: string | null;
  creator: string | null;
  updateTimeMs: number | null;
  shortCode: string | null;
  channelStatus: string | null;
  channelType: string | null;
};

const AGENT_LIST_TIMEOUT_MS = 15_000;
export const CHANNELS_FETCH_CONCURRENCY = 6;

/** 受控并发映射：按固定池容量并发执行异步任务，保持输入顺序，避免瞬时打垮上游网关。 */
export async function pooledMap<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  if (items.length === 0) return results;
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await fn(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function getPlatformJson(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  retryConfig?: OpenJiuwenConfig
): Promise<unknown> {
  const timeoutSignal = AbortSignal.timeout(AGENT_LIST_TIMEOUT_MS);
  const response = await withMs(
    fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    }),
    AGENT_LIST_TIMEOUT_MS
  ).catch(() => { throw new OpenJiuwenError("openJiuwen Agent 列表连接失败或超时", "network"); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if ((response.status === 401 || response.status === 403) && retryConfig) {
      invalidateCachedToken(token);
      const freshToken = await fetchOpenJiuwenToken(retryConfig, signal, fetchImpl).catch(() => null);
      if (freshToken) {
        return getPlatformJson(url, freshToken, fetchImpl, signal);
      }
    }
    if (response.status === 401 || response.status === 403) {
      invalidateCachedToken(token);
    }
    throw new OpenJiuwenError(
      `openJiuwen Agent 列表读取失败 (HTTP ${response.status})`,
      response.status === 401 || response.status === 403 ? "auth" : "agent",
      response.status
    );
  }
  return readJson(response);
}

/** 读取工作空间内的 Agent 目录（名称/描述/状态/可用网页渠道），用于设置页展示与路由绑定。 */
export async function listOpenJiuwenPlatformAgents(
  config: OpenJiuwenConfig,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}
): Promise<OpenJiuwenPlatformAgent[]> {
  const required: Array<[string, string]> = [
    ["认证地址", config.authBase],
    ["Realm", config.realm],
    ["Client ID", config.clientId],
    ["Client Secret", config.clientSecret],
    ["网关地址", config.gateway],
    ["工作空间 ID", config.workspaceId],
  ];
  for (const [label, value] of required) {
    if (!value) throw new OpenJiuwenError(`openJiuwen ${label} 未配置`, "config");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const token = await fetchOpenJiuwenToken(config, opts.signal, fetchImpl);
  const workspace = encodeURIComponent(config.workspaceId);
  const payload = await getPlatformJson(
    `${config.gateway}/v1/0/agent-manager/agents?workspace_id=${workspace}`,
    token,
    fetchImpl,
    opts.signal,
    config
  );
  const record = payload as Record<string, unknown> | unknown[] | null;
  const rows = Array.isArray(record)
    ? record
    : Array.isArray((record as Record<string, unknown> | null)?.agent_list)
      ? ((record as Record<string, unknown>).agent_list as unknown[])
      : Array.isArray((record as Record<string, unknown> | null)?.agentList)
        ? ((record as Record<string, unknown>).agentList as unknown[])
        : [];

  const agents: OpenJiuwenPlatformAgent[] = rows.flatMap(row => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    const agentId = textOf(item.agent_id) || textOf(item.agentId) || textOf(item.id);
    const name = textOf(item.name);
    if (!agentId || !name) return [];
    return [{
      agentId,
      name,
      description: textOf(item.description),
      status: textOf(item.status) || null,
      creator: textOf(item.creator) || null,
      updateTimeMs: numberOrNull(item.update_time),
      shortCode: null,
      channelStatus: null,
      channelType: null,
    }];
  });

  // 渠道单独取：某个 Agent 渠道接口失败不应拖垮整个目录；受控并发避免瞬时打垮网关。
  const withChannels = await pooledMap(agents, CHANNELS_FETCH_CONCURRENCY, async agent => {
    try {
      const channelPayload = await getPlatformJson(
        `${config.gateway}/v1/0/agent-manager/agents/${encodeURIComponent(agent.agentId)}/channels?workspace_id=${workspace}`,
        token,
        fetchImpl,
        opts.signal,
        config
      );
      const channelRecord = channelPayload as Record<string, unknown> | null;
      const channels = Array.isArray(channelRecord?.channel_list)
        ? (channelRecord.channel_list as Array<Record<string, unknown>>)
        : Array.isArray(channelRecord?.channelList)
          ? (channelRecord.channelList as Array<Record<string, unknown>>)
          : [];
      const isReleased = (channel: Record<string, unknown>) => textOf(channel.status).toLowerCase() === "released";
      const isWeb = (channel: Record<string, unknown>) => textOf(channel.channel_type).toUpperCase() === "WEB_PAGE";
      const preferred = channels.find(channel => isWeb(channel) && isReleased(channel))
        ?? channels.find(isReleased)
        ?? channels[0];
      if (!preferred) return agent;
      return {
        ...agent,
        shortCode: textOf(preferred.short_code) || textOf(preferred.shortCode) || null,
        channelStatus: textOf(preferred.status) || null,
        channelType: textOf(preferred.channel_type) || null,
      };
    } catch {
      return agent;
    }
  });

  return withChannels.sort((a, b) => {
    const published = (agent: OpenJiuwenPlatformAgent) => (agent.status?.toLowerCase() === "published" ? 0 : 1);
    return published(a) - published(b) || a.name.localeCompare(b.name, "zh-CN");
  });
}

export type OpenJiuwenPlatformWorkflow = {
  workflowId: string;
  name: string;
  description: string;
  status: string | null;
  creator: string | null;
  updateTimeMs: number | null;
  shortCode: string | null;
  channelStatus: string | null;
  channelType: string | null;
};

/** 工作流目录：接口与 Agent 同构（/v1/0/agent-manager/workflows），渠道同样按 WEB_PAGE 优先。 */
export async function listOpenJiuwenPlatformWorkflows(
  config: OpenJiuwenConfig,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}
): Promise<OpenJiuwenPlatformWorkflow[]> {
  const required: Array<[string, string]> = [
    ["认证地址", config.authBase],
    ["Realm", config.realm],
    ["Client ID", config.clientId],
    ["Client Secret", config.clientSecret],
    ["网关地址", config.gateway],
    ["工作空间 ID", config.workspaceId],
  ];
  for (const [label, value] of required) {
    if (!value) throw new OpenJiuwenError(`openJiuwen ${label} 未配置`, "config");
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const token = await fetchOpenJiuwenToken(config, opts.signal, fetchImpl);
  const workspace = encodeURIComponent(config.workspaceId);
  const payload = await getPlatformJson(
    `${config.gateway}/v1/0/agent-manager/workflows?workspace_id=${workspace}`,
    token,
    fetchImpl,
    opts.signal,
    config
  );
  const record = payload as Record<string, unknown> | unknown[] | null;
  const rows = Array.isArray(record)
    ? record
    : Array.isArray((record as Record<string, unknown> | null)?.workflow_list)
      ? ((record as Record<string, unknown>).workflow_list as unknown[])
      : Array.isArray((record as Record<string, unknown> | null)?.workflowList)
        ? ((record as Record<string, unknown>).workflowList as unknown[])
        : [];

  const workflows: OpenJiuwenPlatformWorkflow[] = rows.flatMap(row => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    const workflowId = textOf(item.workflow_id) || textOf(item.workflowId) || textOf(item.id);
    const name = textOf(item.name);
    if (!workflowId || !name) return [];
    return [{
      workflowId,
      name,
      description: textOf(item.description),
      // 工作流 status 是数字（1=启用），Agent 是字符串；统一转字符串缓存。
      status: textOf(item.status) || (typeof item.status === "number" ? String(item.status) : "") || null,
      creator: textOf(item.creator) || null,
      updateTimeMs: numberOrNull(item.updated_on) ?? numberOrNull(item.update_time),
      shortCode: null,
      channelStatus: null,
      channelType: null,
    }];
  });

  const withChannels = await pooledMap(workflows, CHANNELS_FETCH_CONCURRENCY, async workflow => {
    try {
      const channelPayload = await getPlatformJson(
        `${config.gateway}/v1/0/agent-manager/workflows/${encodeURIComponent(workflow.workflowId)}/channels?workspace_id=${workspace}`,
        token,
        fetchImpl,
        opts.signal,
        config
      );
      const channelRecord = channelPayload as Record<string, unknown> | null;
      const channels = Array.isArray(channelRecord?.channel_list)
        ? (channelRecord.channel_list as Array<Record<string, unknown>>)
        : Array.isArray(channelRecord?.channelList)
          ? (channelRecord.channelList as Array<Record<string, unknown>>)
          : [];
      const isReleased = (channel: Record<string, unknown>) => textOf(channel.status).toLowerCase() === "released";
      const isWeb = (channel: Record<string, unknown>) => textOf(channel.channel_type).toUpperCase() === "WEB_PAGE";
      const preferred = channels.find(channel => isWeb(channel) && isReleased(channel))
        ?? channels.find(isReleased)
        ?? channels[0];
      if (!preferred) return workflow;
      return {
        ...workflow,
        shortCode: textOf(preferred.short_code) || textOf(preferred.shortCode) || null,
        channelStatus: textOf(preferred.status) || null,
        channelType: textOf(preferred.channel_type) || null,
      };
    } catch {
      return workflow;
    }
  });

  return withChannels.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}
