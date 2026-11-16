/**
 * 乐高式原子工作块库（动态基线池）。
 *
 * 依据原型「原子工作块自由组装」板块：
 * - 基于「乐观 O / 最可能 M / 悲观 P」三点工时计算 PERT 期望基线：
 *   E = (O + 4M + P) / 6，标准差 σ = (P - O) / 6
 * - 对照外部市场公允价格带（marketMin/marketMax）评估客户接受度
 * - 每个块可勾选并实例化为 Builder 条目组装进报价单
 *
 * 纯函数、确定性；业态分类覆盖智能体开发 / 软硬一体化 / 企业培训 / 外包驻场。
 */
import { z } from "zod";
import type { BuilderItem } from "./builder";

export const WorkBlockCategorySchema = z.enum(["agent", "appliance", "training", "outsourcing"]);
export type WorkBlockCategory = z.infer<typeof WorkBlockCategorySchema>;

export const WorkBlockSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(200),
  category: WorkBlockCategorySchema,
  /** 乐观工时（人天） */
  optimistic: z.number().min(0.5).max(500),
  /** 最可能工时（人天） */
  mostLikely: z.number().min(0.5).max(500),
  /** 悲观工时（人天） */
  pessimistic: z.number().min(0.5).max(500),
  /** 建议计价模式说明 */
  pricingMode: z.string().trim().max(120),
  /** 市场公允参考区间下限（元） */
  marketMin: z.number().min(0).max(100_000_000),
  /** 市场公允参考区间上限（元） */
  marketMax: z.number().min(0).max(100_000_000),
  /** 映射到 Builder 条目类型 */
  kind: z.enum(["custom", "training", "outsourcing", "hardware"]),
  /** 默认税目（service/hardware 为历史别名，读取时归一化为 service_6/hardware_13） */
  taxCategory: z.preprocess(
    (value) => (value === "service" ? "service_6" : value === "hardware" ? "hardware_13" : value),
    z.enum(["service_6", "hardware_13", "software_license_13", "tech_dev_0"]).default("service_6")
  ),
  note: z.string().trim().max(300).default(""),
});
export type WorkBlock = z.infer<typeof WorkBlockSchema>;

export const CATEGORY_LABEL: Record<WorkBlockCategory, string> = {
  agent: "智能体 / 知识库开发",
  appliance: "软硬件一体交付",
  training: "企业培训",
  outsourcing: "外包 / 驻场",
};

/** PERT 期望基线：E = (O + 4M + P) / 6。 */
export function pertExpected(block: Pick<WorkBlock, "optimistic" | "mostLikely" | "pessimistic">): number {
  return Math.round(((block.optimistic + 4 * block.mostLikely + block.pessimistic) / 6) * 10) / 10;
}

/** PERT 标准差：σ = (P - O) / 6（风险储备参考）。 */
export function pertSigma(block: Pick<WorkBlock, "optimistic" | "pessimistic">): number {
  return Math.round(((block.pessimistic - block.optimistic) / 6) * 100) / 100;
}

/** 客户接受度：报价落在市场价格带内的比例位置（0 = 低于带下限，1 = 高于带上限）。 */
export function marketPosition(price: number, marketMin: number, marketMax: number): number | null {
  if (marketMax <= marketMin) return null;
  return Math.round(((price - marketMin) / (marketMax - marketMin)) * 100) / 100;
}

/** 市场接受度标签。 */
export function marketAcceptance(price: number, block: Pick<WorkBlock, "marketMin" | "marketMax">): "偏低" | "公允" | "偏高" | "无参考" {
  const pos = marketPosition(price, block.marketMin, block.marketMax);
  if (pos === null) return "无参考";
  if (pos < 0) return "偏低";
  if (pos > 1) return "偏高";
  return "公允";
}

/** 原子工作块库（覆盖四大业态）。 */
export const WORK_BLOCKS: WorkBlock[] = [
  // ── 智能体软件开发 ──
  {
    key: "agent-rag-platform", name: "企业级 RAG 知识库平台", category: "agent",
    optimistic: 12, mostLikely: 18, pessimistic: 30, pricingMode: "按人天（角色单价）", marketMin: 80000, marketMax: 150000,
    kind: "custom", taxCategory: "service_6", note: "混合检索、权限隔离与评测护栏",
  },
  {
    key: "agent-multi-orchestration", name: "多智能体编排与 MCP 工具链", category: "agent",
    optimistic: 10, mostLikely: 14, pessimistic: 24, pricingMode: "按人天（角色单价）", marketMin: 100000, marketMax: 160000,
    kind: "custom", taxCategory: "service_6", note: "意图路由、工具接入与护栏评测",
  },
  {
    key: "agent-workflow-custom", name: "业务工作流定制对接", category: "agent",
    optimistic: 6, mostLikely: 10, pessimistic: 18, pricingMode: "按人天（角色单价）", marketMin: 36000, marketMax: 72000,
    kind: "custom", taxCategory: "service_6", note: "内部 API 对接与流程编排",
  },
  // ── 软硬一体化 ──
  {
    key: "appliance-node", name: "推理一体机节点（含底座镜像）", category: "appliance",
    optimistic: 2, mostLikely: 4, pessimistic: 6, pricingMode: "按采购金额", marketMin: 195000, marketMax: 225000,
    kind: "hardware", taxCategory: "hardware_13", note: "硬件 13% 税率独立核算毛利",
  },
  {
    key: "appliance-cluster-deploy", name: "集群部署与多卡调优", category: "appliance",
    optimistic: 6, mostLikely: 10, pessimistic: 16, pricingMode: "按人天（角色单价）", marketMin: 48000, marketMax: 96000,
    kind: "custom", taxCategory: "service_6", note: "分布式部署、并发压测与 TPOT 达标",
  },
  // ── 企业培训 ──
  {
    key: "training-llm-eng", name: "大模型工程化实战内训", category: "training",
    optimistic: 1.5, mostLikely: 2, pessimistic: 4, pricingMode: "按人天（角色单价）", marketMin: 36000, marketMax: 54000,
    kind: "training", taxCategory: "service_6", note: "含课件与实验环境，限 30 人",
  },
  {
    key: "training-npu-tuning", name: "异构算力调优专项课", category: "training",
    optimistic: 2, mostLikely: 3, pessimistic: 5, pricingMode: "按人天（角色单价）", marketMin: 45000, marketMax: 72000,
    kind: "training", taxCategory: "service_6", note: "NPU 适配与推理调优实战",
  },
  // ── 外包驻场 ──
  {
    key: "out-fde-onsite", name: "FDE 驻场工程师（按人月）", category: "outsourcing",
    optimistic: 1, mostLikely: 2, pessimistic: 3, pricingMode: "按人月", marketMin: 60000, marketMax: 80000,
    kind: "outsourcing", taxCategory: "service_6", note: "对标市场岗位月单价",
  },
  {
    key: "out-ops-support", name: "运维护航驻场（按人月）", category: "outsourcing",
    optimistic: 1, mostLikely: 1.5, pessimistic: 3, pricingMode: "按人月", marketMin: 45000, marketMax: 65000,
    kind: "outsourcing", taxCategory: "service_6", note: "日常护航与业务联调",
  },
];

/**
 * 把工作块实例化为 Builder 条目（roleId 由调用方按当前费率填默认角色）。
 * 驻场块按人月计量；硬件块按采购金额计量，加入后须补填金额。
 */
export function workBlockToBuilderItem(block: WorkBlock, defaultRoleId: string): BuilderItem {
  const expected = pertExpected(block);
  return {
    id: `wb-${block.key}-${Date.now()}`,
    kind: block.kind,
    name: block.name,
    note: block.note,
    roleId: block.kind === "hardware" ? "" : defaultRoleId,
    taxCategory: block.taxCategory,
    days: block.kind === "custom" || block.kind === "training" ? expected : 0,
    factor: 1,
    headcount: block.kind === "outsourcing" ? 1 : 0,
    months: block.kind === "outsourcing" ? expected : 0,
    extraCost: 0,
    discountPct: null,
  };
}
