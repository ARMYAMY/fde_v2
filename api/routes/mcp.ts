import { Hono, type Context } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { z } from "zod";
import type { SessionUser } from "../context";
import { AgentRateLimitError, resolveAgentToken } from "../services/quoteAgentService";
import {
  AgentInputError,
  addQuoteMemory,
  agentErrorStatus,
  createQuoteDraft,
  getQuoteBaselines,
  getQuoteDiff,
  searchQuoteMemory,
  simulateQuoteMargin,
} from "../services/quoteAgentTools";

type AgentEnv = { Bindings: HttpBindings; Variables: { agentUser: SessionUser } };

const DiscountSchema = z.number().min(0).max(100).optional();
const RequestIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_:-]+$/).optional();

const ItemsSchema = z.array(z.record(z.string(), z.unknown())).min(1).max(200);

const DraftSchema = z.object({
  meta: z.object({
    title: z.string().trim().min(1).max(200),
    customerName: z.string().trim().min(1).max(200),
    project: z.string().trim().max(200).optional(),
  }),
  items: ItemsSchema,
  discount_pct: DiscountSchema,
  risk_notes: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
  request_id: RequestIdSchema,
});

const SimulateSchema = z.object({
  items: ItemsSchema,
  discount_pct: DiscountSchema,
  budget_total: z.number().min(0).max(100_000_000).optional().nullable(),
}).passthrough();

const DiffSchema = z.object({
  quote_id: z.number().int().positive(),
  base_ver: z.number().int().min(0),
  target_ver: z.number().int().min(0),
});

const MemoryQuerySchema = z.object({
  query: z.string().trim().max(200).optional(),
  customer: z.string().trim().max(200).optional(),
  quote_id: z.number().int().positive().optional(),
  kind: z.enum(["feedback", "outcome"]).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const MemoryAddSchema = z.object({
  quote_id: z.number().int().positive(),
  kind: z.enum(["feedback", "outcome"]),
  content: z.string().trim().min(1).max(4000),
});

const ITEM_JSON_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "条目唯一 id" },
    kind: { type: "string", enum: ["custom", "training", "outsourcing", "hardware"] },
    name: { type: "string" },
    note: { type: "string" },
    roleId: { type: "string", description: "来自 list_quote_baselines 的 roles[].key" },
    taxCategory: { type: "string", enum: ["service_6", "hardware_13", "software_license_13", "tech_dev_0"], description: "税目：service_6 服务6% / hardware_13 硬件代采13% / software_license_13 自研软件13%（含10%即征即退红利）/ tech_dev_0 技术开发0%免税" },
    days: { type: "number", description: "定制/培训人天；驻场为 0" },
    factor: { type: "number", description: "复杂度/备课系数，默认 1" },
    headcount: { type: "integer", description: "驻场人数" },
    months: { type: "number", description: "驻场月数" },
    extraCost: { type: "number", description: "附加成本（元），硬件代采填采购金额" },
    discountPct: { type: ["number", "null"], description: "行级应付比例；null 跟随整单" },
    priceOverride: { type: ["number", "null"], description: "对外未税一口价；null 按价目表" },
  },
  required: ["id", "kind", "name"],
} as const;

const TOOLS = [
  {
    name: "list_quote_baselines",
    title: "获取报价基线",
    description: "获取当前生效的 FDE 价目表：角色与人天单价、税率、毛利红线、自进化校准系数和原子工作块库。不返回内部成本。",
    inputSchema: { type: "object", properties: { category: { type: "string", enum: ["all", "agent", "appliance", "training", "outsourcing"] } } },
  },
  {
    name: "simulate_quote_margin",
    title: "试算报价与毛利",
    description: "按公开人天单价及混合税率计算含税总价；毛利状态统一为 REVIEW_REQUIRED，requires_web_margin_review=true，须在 Web 端复核真实毛利。不返回任何内部成本派生结论。所有令牌共享每用户每分钟 6 次、每小时 30 次额度。不会创建报价。",
    inputSchema: {
      type: "object",
      properties: {
        items: { type: "array", items: ITEM_JSON_SCHEMA, minItems: 1 },
        discount_pct: { type: "number", description: "整单应付比例，100 为原价" },
        budget_total: { type: ["number", "null"], description: "客户目标含税预算（元）" },
      },
      required: ["items"],
    },
  },
  {
    name: "create_quote_draft",
    title: "创建报价草稿",
    description: "把 Agent 拆解的明细写入公共报价系统，生成 DRAFT 草稿并返回 quote_id 与 Web 预览链接。只有草稿权限，导出与审批仍需在 Web 端完成。",
    inputSchema: {
      type: "object",
      properties: {
        meta: { type: "object", properties: { title: { type: "string" }, customerName: { type: "string" }, project: { type: "string" } }, required: ["title", "customerName"] },
        items: { type: "array", items: ITEM_JSON_SCHEMA, minItems: 1 },
        discount_pct: { type: "number" },
        risk_notes: { type: "array", items: { type: "string" }, description: "交付盲区与风险提示" },
        request_id: { type: "string", maxLength: 128, pattern: "^[A-Za-z0-9_:-]+$", description: "同一次创建及其重试复用此标识，避免重复草稿" },
      },
      required: ["meta", "items"],
    },
  },
  {
    name: "get_quote_diff",
    title: "对比报价版本",
    description: "对比同一报价的两个修订版本，返回含税总价差额和逐行增删改明细，可用于撰写向客户解释调价的邮件。",
    inputSchema: {
      type: "object",
      properties: { quote_id: { type: "number" }, base_ver: { type: "number" }, target_ver: { type: "number" } },
      required: ["quote_id", "base_ver", "target_ver"],
    },
  },
  {
    name: "search_quote_memory",
    title: "检索团队报价记忆",
    description: "检索全团队共享的客户反馈与成交经验，按客户、报价或关键词过滤。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        customer: { type: "string" },
        quote_id: { type: "number" },
        kind: { type: "string", enum: ["feedback", "outcome"] },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "add_quote_memory",
    title: "记录团队报价记忆",
    description: "把客户反馈或成交结果写入团队共享记忆，供所有销售与 FDE 后续检索。",
    inputSchema: {
      type: "object",
      properties: {
        quote_id: { type: "number" },
        kind: { type: "string", enum: ["feedback", "outcome"] },
        content: { type: "string" },
      },
      required: ["quote_id", "kind", "content"],
    },
  },
] as const;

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

function rest(handler: (c: Context<AgentEnv>) => Promise<unknown>) {
  return async (c: Context<AgentEnv>) => {
    try {
      return c.json(await handler(c));
    } catch (error) {
      const status = agentErrorStatus(error);
      if (error instanceof AgentRateLimitError) c.header("Retry-After", String(error.retryAfterSeconds));
      return c.json({ error: status >= 500 ? "报价服务暂不可用，请稍后重试" : error instanceof Error ? error.message : "请求失败" }, statusCode(status));
    }
  };
}

/** PAT 鉴权：仅接受在「AI 中台 → 设置 → Agent 接入」创建的个人令牌。 */
export const mcpRoutes = new Hono<AgentEnv>();

mcpRoutes.use("*", async (c, next) => {
  const token = (c.req.header("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  const user = token ? resolveAgentToken(token) : null;
  if (!user) {
    return c.json(
      { error: "Unauthorized", message: "缺少有效的 Agent 访问令牌。请在「AI 中台 → 设置 → Agent 接入」创建 PAT，并以 Authorization: Bearer <token> 调用。" },
      401,
      { "WWW-Authenticate": 'Bearer realm="fde-quote"' }
    );
  }
  c.set("agentUser", user);
  await next();
});

mcpRoutes.get("/tools", c => c.json({ tools: TOOLS }));

mcpRoutes.get("/baselines", rest(async c => {
  const category = c.req.query("category");
  const payload = await getQuoteBaselines(c.get("agentUser"));
  if (!category || category === "all") return payload;
  return { ...payload, work_blocks: payload.work_blocks.filter(block => block.category === category) };
}));

mcpRoutes.post("/simulate", rest(async c => {
  const input = SimulateSchema.parse(await readJson(c));
  return simulateQuoteMargin(c.get("agentUser"), { items: input.items, discountPct: input.discount_pct, budgetTotal: input.budget_total ?? null });
}));

mcpRoutes.post("/quotes/draft", rest(async c => {
  const input = DraftSchema.parse(await readJson(c));
  const created = await createQuoteDraft(c.get("agentUser"), {
    meta: input.meta,
    items: input.items,
    discountPct: input.discount_pct,
    riskNotes: input.risk_notes,
    requestId: input.request_id,
  });
  const { preview_path, ...rest } = created;
  return { ...rest, preview_url: `${publicOrigin(c)}/#${preview_path}` };
}));

mcpRoutes.get("/quotes/:id/diff", rest(async c => {
  const input = DiffSchema.parse({
    quote_id: Number(c.req.param("id")),
    base_ver: Number(c.req.query("base_ver")),
    target_ver: Number(c.req.query("target_ver")),
  });
  return getQuoteDiff(c.get("agentUser"), { quoteId: input.quote_id, baseVer: input.base_ver, targetVer: input.target_ver });
}));

mcpRoutes.get("/memory", rest(async c => {
  const input = MemoryQuerySchema.parse({
    query: c.req.query("query"),
    customer: c.req.query("customer"),
    quote_id: c.req.query("quote_id") ? Number(c.req.query("quote_id")) : undefined,
    kind: c.req.query("kind"),
    limit: c.req.query("limit") ? Number(c.req.query("limit")) : undefined,
  });
  return { items: await searchQuoteMemory(c.get("agentUser"), input) };
}));

mcpRoutes.post("/memory", rest(async c => {
  const input = MemoryAddSchema.parse(await readJson(c));
  return addQuoteMemory(c.get("agentUser"), { quoteId: input.quote_id, kind: input.kind, content: input.content });
}));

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
        serverInfo: { name: "fde-quote", title: "FDE 报价工作台", version: "1.0.0" },
        instructions: "先调用 list_quote_baselines 获取公司基线，再 simulate_quote_margin 试算公开金额，最后 create_quote_draft 推送草稿，创建重试须复用 request_id。毛利状态统一为 REVIEW_REQUIRED，实际成本与毛利须由 Web 端负责人复核。不要凭记忆估算工时，不要创建正式报价或导出。",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = request.params?.name as string | undefined;
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(c.get("agentUser"), name, args);
        const payload = name === "create_quote_draft" && result && "preview_path" in result
          ? { ...result, preview_url: `${publicOrigin(c)}/#${result.preview_path}` } : result;
        return reply({ content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError: false });
      } catch (error) {
        if (error instanceof AgentRateLimitError) c.header("Retry-After", String(error.retryAfterSeconds));
        const message = agentErrorStatus(error) >= 500 ? "报价服务暂不可用，请稍后重试" : error instanceof Error ? error.message : "工具调用失败";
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

export async function callTool(user: SessionUser, name: string | undefined, args: Record<string, unknown>) {
  switch (name) {
    case "list_quote_baselines": {
      const payload = await getQuoteBaselines(user);
      const category = args.category as string | undefined;
      return !category || category === "all" ? payload : { ...payload, work_blocks: payload.work_blocks.filter(block => block.category === category) };
    }
    case "simulate_quote_margin": {
      const parsed = SimulateSchema.parse(args);
      return simulateQuoteMargin(user, { items: parsed.items, discountPct: parsed.discount_pct, budgetTotal: parsed.budget_total ?? null });
    }
    case "create_quote_draft": {
      const parsed = DraftSchema.parse(args);
      const created = await createQuoteDraft(user, {
        meta: parsed.meta,
        items: parsed.items,
        discountPct: parsed.discount_pct,
        riskNotes: parsed.risk_notes,
        requestId: parsed.request_id,
      });
      return created;
    }
    case "get_quote_diff": {
      const parsed = DiffSchema.parse(args);
      return getQuoteDiff(user, { quoteId: parsed.quote_id, baseVer: parsed.base_ver, targetVer: parsed.target_ver });
    }
    case "search_quote_memory":
      return { items: await searchQuoteMemory(user, MemoryQuerySchema.parse(args)) };
    case "add_quote_memory": {
      const parsed = MemoryAddSchema.parse(args);
      return addQuoteMemory(user, { quoteId: parsed.quote_id, kind: parsed.kind, content: parsed.content });
    }
    default:
      throw new AgentInputError(`未知工具：${name ?? "(空)"}`);
  }
}
