import {
  DEFAULT_TAX_CONFIG,
  instantiateCatalogEntry,
  type BuilderItem,
  type BuilderRole,
} from "@contracts/builder";
import type { PriceBookCatalogEntry } from "@contracts/quote";
import type { TaxCategory } from "@contracts/builder";
import { BuilderDraftSchema, type BuilderDraft } from "@/lib/quoteDraft";

/** 报价列表空状态的「模板快速开始」卡片：点击后把预置明细写进新建页既有的草稿暂存，再跳转。 */
export type QuoteTemplateId = "agent-software" | "ai-compute" | "training-onsite";

export type QuoteTemplate = {
  id: QuoteTemplateId;
  emoji: string;
  title: string;
  /** 卡片副标题：与模板预置明细一一对应，不改写用户给定的口径。 */
  description: string;
  /** 卡片右下角的毛利/结构提示。 */
  footnote: string;
  /** 预填报价标题。 */
  quoteTitle: string;
  /** 预填到工作台「客户需求」输入框的说明，方便用户从模板继续编辑。 */
  requirementText: string;
  /** 明细行定义：数量/人天/税目都在这里，单价一律取当前启用的价目表。 */
  rows: TemplateRow[];
};

/**
 * 一行预置明细。
 * - `catalogKey`：优先取该价目表条目（硬件/云/软件/差旅），单价与成本都来自价目表，不在前端写死金额
 * - `roleKey`：人力行按角色人天单价计算，人天/人月数由 `days`/`headcount+months` 决定
 */
type TemplateRow =
  | { kind: "catalog"; key: string; category: PriceBookCatalogEntry["category"]; quantity: number; name?: string; helper?: string }
  | { kind: "labor"; name: string; note: string; roleKey: string; days: number; kindType: "custom" | "training" }
  | { kind: "outsourcing"; name: string; note: string; roleKey: string; headcount: number; months: number };

export const QUOTE_TEMPLATES: QuoteTemplate[] = [
  {
    id: "agent-software",
    emoji: "🤖",
    title: "智能体软件开发示例",
    description: "意图路由、RAG 知识库、MCP 工具接入与自研 License，预估毛利 56%",
    footnote: "软件 13% / 服务 6% 混合税目",
    quoteTitle: "智能体软件开发项目报价（模板）",
    requirementText:
      "客户需要一套企业智能体应用：意图路由与会话编排、RAG 知识库检索、MCP 工具接入，并采购自研 Multi-Agent 平台 License。请按模板预置明细核对人天、单价与税目后保存。",
    rows: [
      { kind: "labor", name: "意图路由与会话编排", note: "多轮意图识别、兜底与人工转接编排", roleKey: "fde_senior", days: 8, kindType: "custom" },
      { kind: "labor", name: "RAG 知识库与检索链路", note: "文档解析、向量检索与召回评估", roleKey: "fde_mid", days: 10, kindType: "custom" },
      { kind: "labor", name: "MCP 工具接入与联调", note: "工具协议接入、鉴权与联调回归", roleKey: "fde_mid", days: 6, kindType: "custom" },
      { kind: "catalog", key: "license-multi-agent", category: "software_expense", quantity: 1 },
    ],
  },
  {
    id: "ai-compute",
    emoji: "🖥️",
    title: "软硬一体算力中心示例",
    description: "8 卡昇腾/GPU 服务器代采、推理调优与 Token 年包，混合税率示例",
    footnote: "硬件 13% / 服务 6% 混合税率",
    quoteTitle: "软硬一体算力中心项目报价（模板）",
    requirementText:
      "客户要建一套软硬一体推理算力中心：8 卡训推服务器与组网辅材代采、推理服务部署调优、Token 年包预充值。模板已按硬件 13% / 服务 6% 混合税目预置明细，请核对数量与单价后保存。",
    rows: [
      { kind: "catalog", key: "appliance-train-8card", category: "hardware", quantity: 1 },
      { kind: "catalog", key: "network-rack-bundle", category: "hardware", quantity: 1 },
      { kind: "labor", name: "推理服务部署与性能调优", note: "推理引擎选型、压测与吞吐/时延调优", roleKey: "llm_expert", days: 10, kindType: "custom" },
      { kind: "catalog", key: "token-annual-100m", category: "cloud", quantity: 2 },
    ],
  },
  {
    id: "training-onsite",
    emoji: "🎓",
    title: "企业实训与驻场外包示例",
    description: "3 天定制内训课包、2 人月 FDE 驻场与异地差旅包干",
    footnote: "服务 6% 税目，含差旅包干",
    quoteTitle: "企业实训与驻场外包报价（模板）",
    requirementText:
      "客户要求 3 天定制内训课包 + 2 人月 FDE 驻场交付，异地差旅食宿按包干结算。模板已按服务 6% 税目预置明细，请核对人天与人月后保存。",
    rows: [
      { kind: "labor", name: "3 天定制内训课包", note: "按客户场景定制课纲、现场授课与结课评估", roleKey: "principal_architect", days: 3, kindType: "training" },
      { kind: "outsourcing", name: "FDE 驻场交付（2 人月）", note: "2 人 × 1 个月现场驻场，按人月折算人天计价", roleKey: "fde_senior", headcount: 2, months: 1 },
      { kind: "catalog", key: "travel-onsite-package", category: "software_expense", quantity: 40 },
    ],
  },
];

function resolveRoleId(roles: BuilderRole[], preferred: string): string {
  return roles.find(role => role.id === preferred)?.id ?? roles[0]?.id ?? "";
}

function resolveCatalogEntry(catalog: PriceBookCatalogEntry[], key: string, category: PriceBookCatalogEntry["category"]) {
  // 管理员可能调整过价目表：先按种子 key 找，找不到就退回同组第一条，仍找不到则该行不预置。
  return catalog.find(entry => entry.key === key) ?? catalog.find(entry => entry.category === category);
}

/** 把模板行实例化为可编辑明细；单价/成本来自当前启用的价目表，金额由既有计价规则计算。 */
function buildRows(template: QuoteTemplate, roles: BuilderRole[], catalog: PriceBookCatalogEntry[]): BuilderItem[] {
  const items: BuilderItem[] = [];
  template.rows.forEach((row, index) => {
    const id = `tpl-${template.id}-${index + 1}`;
    if (row.kind === "catalog") {
      const entry = resolveCatalogEntry(catalog, row.key, row.category);
      if (!entry) return;
      const item = instantiateCatalogEntry(entry, "", DEFAULT_TAX_CONFIG);
      items.push({ ...item, id, quantity: row.quantity, name: row.name ?? item.name });
      return;
    }
    const roleId = resolveRoleId(roles, row.roleKey);
    if (!roleId) return;
    const base = {
      id,
      name: row.name,
      note: row.note,
      roleId,
      taxCategory: "service_6" as TaxCategory,
      factor: 1,
      extraCost: 0,
      discountPct: null,
      priceOverride: null,
    };
    if (row.kind === "outsourcing") {
      items.push({ ...base, kind: "outsourcing", days: 0, headcount: row.headcount, months: row.months });
      return;
    }
    items.push({ ...base, kind: row.kindType, days: row.days, headcount: 0, months: 0 });
  });
  return items;
}

/**
 * 生成可写入新建页草稿暂存的模板数据；价目表未就绪（无人力角色或无可计价条目）时返回 null。
 * 金额与毛利一律由工作台按价目表重算，这里只给数量、人天与税目。
 */
export function buildTemplateDraft(
  template: QuoteTemplate,
  input: { roles: BuilderRole[]; catalog: PriceBookCatalogEntry[] }
): { draft: BuilderDraft; title: string } | null {
  const items = buildRows(template, input.roles, input.catalog);
  if (items.length === 0) return null;
  const draft = BuilderDraftSchema.parse({
    items,
    discountPct: 100,
    generatedItemIds: [],
    estimate: null,
    requirement: { text: template.requirementText, materials: [], completed: false },
  });
  return { draft, title: template.quoteTitle };
}
