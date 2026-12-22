import { z } from "zod";
import type { SessionUser } from "../../context";
import type { McpTool } from "./tool";
import {
  AgentInputError,
  addQuoteMemory,
  createQuoteDraft,
  getQuoteBaselines,
  getQuoteDiff,
  searchQuoteMemory,
  simulateQuoteMargin,
} from "../../services/quoteAgentTools";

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

async function callQuoteTool(user: SessionUser, name: string | undefined, args: Record<string, unknown>) {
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

export const quoteTools: readonly McpTool[] = TOOLS.map(tool => ({
  ...tool,
  requiredScope: "quote" as const,
  execute: (user: SessionUser, args: Record<string, unknown>) => callQuoteTool(user, tool.name, args),
}));
