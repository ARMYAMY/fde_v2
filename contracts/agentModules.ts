/**
 * 智能体业务入口注册表（规范：docs/ai-middle-agent-integration-spec.md）。
 * - moduleKey 一经发布不得改名或复用；显示名 label / 说明可随时改（只影响界面）。
 * - kinds 声明本模块允许绑定的目标类型；未声明 workflow 的模块不允许绑工作流。
 * - 新增模块 = 这里加一项 + 调用处用 resolveOpenJiuwenTargets(moduleKey)，设置页自动出现该行。
 */
export const AGENT_MODULES = {
  contractQuoteDefault: {
    label: "模块默认智能体",
    description: "合同报价中未单独绑定的入口使用此智能体",
    kinds: ["agent"],
  },
  quoteAdvice: {
    label: "报价建议",
    description: "报价详情 AI 归纳与建议",
    kinds: ["agent", "workflow"],
  },
  quoteDraft: {
    label: "AI 起草报价",
    description: "客户需求转报价草稿",
    kinds: ["agent", "workflow"],
  },
  quoteEstimate: {
    label: "需求核对与工作量估算",
    description: "新建报价时核对交付范围、待确认问题和工作量",
    kinds: ["agent", "workflow"],
  },
  quoteOptimize: {
    label: "保毛利方案",
    description: "解释 FDE 生成的保毛利方案",
    kinds: ["agent", "workflow"],
  },
  quotePolish: {
    label: "报价文案润色",
    description: "报价标题、范围与商务文案",
    kinds: ["agent", "workflow"],
  },
  quoteRewrite: {
    label: "AI 改价助手",
    description: "按指令改价或答疑",
    kinds: ["agent", "workflow"],
  },
  contractReview: {
    label: "合同条款审查",
    description: "合同条款风险审查与批注",
    kinds: ["agent", "workflow"],
  },
} as const satisfies Record<string, { label: string; description: string; kinds: ReadonlyArray<AgentTargetKind> }>;

export type AgentTargetKind = "agent" | "workflow";
export type ModuleKey = keyof typeof AGENT_MODULES;

export function isModuleKey(value: string): value is ModuleKey {
  return Object.prototype.hasOwnProperty.call(AGENT_MODULES, value);
}
