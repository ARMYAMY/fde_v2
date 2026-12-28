import { Hono, type Context } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { AgentRateLimitError, resolveAgentToken, type AgentPrincipal } from "../services/quoteAgentService";
import { AgentInputError, agentErrorStatus } from "../services/quoteAgentTools";
import { createToolRegistry } from "../application/mcp/tool";
import { quoteTools } from "../application/mcp/quoteTools";
import { projectTools } from "../application/mcp/projectTools";
import { redeemProjectFile } from "./mcpDownload";

export type AgentEnv = { Bindings: HttpBindings; Variables: {
  principal: AgentPrincipal;
  resolveCurrent: () => AgentPrincipal | null;
} };
const registry = createToolRegistry([...quoteTools, ...projectTools]);

function publicOrigin(c: Context<AgentEnv>) {
  const fallback = new URL(c.req.url).origin;
  const proto = c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.slice(0, -1);
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? new URL(c.req.url).host;
  if (!/^(https?)$/.test(proto) || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return fallback;
  try { return new URL(`${proto}://${host}`).origin; } catch { return fallback; }
}

// Basic JSON tools across Streamable HTTP revisions, without session state.
const PROTOCOL_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"];
const LATEST_PROTOCOL = PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1]!;

async function readJson(c: Context<AgentEnv>) {
  try {
    return await c.req.json();
  } catch {
    throw new AgentInputError("请求体必须是合法 JSON");
  }
}

const statusCode = (status: number) => status as 400 | 401 | 403 | 404 | 409 | 412 | 429 | 500 | 503;

function preview(c: Context<AgentEnv>, result: unknown, rpc: boolean) {
  if (!result || typeof result !== "object" || !("preview_path" in result)) return result;
  const { preview_path, ...other } = result;
  return { ...(rpc ? result : other), preview_url: `${publicOrigin(c)}/#${preview_path}` };
}

function rest(name: string, input: (c: Context<AgentEnv>) => unknown = readJson) {
  return async (c: Context<AgentEnv>) => {
    try {
      const result = await registry.call(c.get("principal"), "rest", name, await input(c));
      return c.json((name === "create_quote_draft" ? preview(c, result, false) : result) ?? null);
    } catch (error) {
      const status = agentErrorStatus(error);
      if (error instanceof AgentRateLimitError) c.header("Retry-After", String(error.retryAfterSeconds));
      return c.json({ error: status >= 500 ? "报价服务暂不可用，请稍后重试" : error instanceof Error ? error.message : "请求失败" }, statusCode(status));
    }
  };
}

export const mcpRoutes = new Hono<AgentEnv>();

mcpRoutes.use("*", async (c, next) => {
  const token = (c.req.header("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  c.header("Cache-Control", "no-store");
  const resolveCurrent = () => token ? resolveAgentToken(token) : null;
  const principal = resolveCurrent();
  if (!principal) {
    return c.json(
      { error: "Unauthorized", message: "缺少有效的 Agent 访问令牌。请在「系统设置 → 个人设置 → Agent 接入」创建 PAT，并以 Authorization: Bearer <token> 调用。" },
      401,
      { "WWW-Authenticate": 'Bearer realm="fde-quote"' }
    );
  }
  c.set("principal", principal);
  c.set("resolveCurrent", resolveCurrent);
  await next();
});

mcpRoutes.post("/project-files/redeem", redeemProjectFile);
mcpRoutes.get("/tools", c => c.json({ tools: registry.list(c.get("principal"), "rest") }));
mcpRoutes.get("/baselines", rest("list_quote_baselines", c => c.req.query()));
mcpRoutes.post("/simulate", rest("simulate_quote_margin"));
mcpRoutes.post("/quotes/draft", rest("create_quote_draft"));
mcpRoutes.get("/quotes/:id/diff", rest("get_quote_diff", c => ({
  ...c.req.query(),
  quote_id: Number(c.req.param("id")),
  base_ver: Number(c.req.query("base_ver")),
  target_ver: Number(c.req.query("target_ver")),
})));
mcpRoutes.get("/memory", rest("search_quote_memory", c => ({
  ...c.req.query(),
  quote_id: c.req.query("quote_id") ? Number(c.req.query("quote_id")) : undefined,
  limit: c.req.query("limit") ? Number(c.req.query("limit")) : undefined,
})));
mcpRoutes.post("/memory", rest("add_quote_memory"));

/** MCP Streamable HTTP：initialize / tools/list / tools/call，返回 JSON 响应。 */
mcpRoutes.post("/rpc", async c => {
  const version = c.req.header("MCP-Protocol-Version");
  if (version && !PROTOCOL_VERSIONS.includes(version)) return c.json({ error: "Unsupported MCP protocol version" }, 400);
  let request: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
  try {
    request = await readJson(c);
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const id = request && typeof request === "object" && !Array.isArray(request) ? request.id ?? null : null;
  const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id, result }, 200);
  const fail = (code: number, message: string) => c.json({ jsonrpc: "2.0", id, error: { code, message } }, 200);

  if (!request || Array.isArray(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string" || !request.method) return fail(-32600, "Invalid Request");
  // MCP 通知：规范要求 202 Accepted 且无响应体。注意不能用 c.body(null, 202)——
  // Hono 会补上 content-type: text/plain，MCP Java SDK 会把非 JSON/SSE 的类型当作
  // "Unknown media type" 致命错误（openJiuwen 平台因此误报认证失败 02401164）。
  if (request.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: { "Content-Length": "0" } });

  switch (request.method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(String(request.params?.protocolVersion)) ? request.params!.protocolVersion : LATEST_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "fde-quote", title: "知行汇", version: "1.0.0" },
        instructions: !c.get("principal").scopes.includes("quote")
          ? "仅使用 tools/list 返回的查询工具。项目范围由当前账号决定，项目编辑尚未开放。"
          : "报价操作先调用 list_quote_baselines 获取公司基线，再 simulate_quote_margin 试算公开金额，最后 create_quote_draft 推送草稿，创建重试须复用 request_id。毛利状态统一为 REVIEW_REQUIRED，实际成本与毛利须由 Web 端负责人复核。不要凭记忆估算工时，不要创建正式报价或导出。",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: registry.list(c.get("principal"), "rpc") });
    case "tools/call": {
      const name = request.params?.name;
      const args = request.params?.arguments === undefined ? {} : request.params.arguments;
      try {
        const result = await registry.call(c.get("principal"), "rpc", name, args, c.get("resolveCurrent"));
        const payload = name === "create_quote_draft" ? preview(c, result, true) : result;
        return reply({ content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError: false });
      } catch (error) {
        if (error instanceof AgentRateLimitError) c.header("Retry-After", String(error.retryAfterSeconds));
        const status = agentErrorStatus(error);
        const message = status === 403 ? "工具不可用或未授权" : status >= 500 ? "服务暂不可用，请稍后重试"
          : error instanceof AgentRateLimitError ? error.message : "工具调用失败，请检查参数或访问权限";
        return reply({ content: [{ type: "text", text: `错误：${message}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Unknown method: ${request.method}`);
  }
});

/**
 * MCP Streamable HTTP GET：按协议规范，服务端可不提供 SSE 事件流。
 * 正确行为是返回 405 + Allow: POST，让客户端按无服务端推送模式继续用 POST JSON-RPC。
 * （此前 405 响应未带 Allow 头，且正文为普通 JSON——Java SDK 会把没有 Allow: POST 的 405
 * 当成致命错误走异常分支，最终被平台误报为「认证失败 02401164」。）
 */
mcpRoutes.get("/rpc", c =>
  c.body("SSE stream not supported. Use POST with JSON-RPC.", 405, {
    "Allow": "POST",
    "Content-Type": "text/plain; charset=utf-8",
  })
);
