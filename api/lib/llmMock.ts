/**
 * api/lib/llmMock.ts — 测试用模拟 LLM（LLM_MOCK=1 时启用）
 * 返回能通过 Zod 校验的确定性数据，用于无 Key 环境下的全量测试。
 */
import type { ZodType } from "zod";
import { chatMessageText, type ChatMessage } from "./llm";

export function mockChatJson<T>(messages: ChatMessage[], schema: ZodType<T>): T {
  const joined = messages.map(chatMessageText).join("\n");

  // 客户需求图片转写场景（视觉识别）
  if (joined.includes("客户需求图片转写")) {
    return schema.parse({
      text: "【模拟】客户需要一个内部知识库问答系统，接入企业微信并完成操作培训。",
      unclear: false,
    }) as T;
  }

  // 报价文案改写场景
  if (joined.includes("报价文案助手")) {
    return schema.parse({
      suggestion: "【模拟】专业报价文案",
      cautions: [],
    }) as T;
  }

  // 简报场景
  if (joined.includes("拜访简报") || joined.includes("拜访前简报")) {
    return schema.parse({
      snapshot: "【模拟】客户目前处于 POC 验证阶段，核心关注数据安全与 ROI。",
      keyPeople: [
        { name: "张总", role: "决策人", note: "关注 ROI，态度积极" },
        { name: "李工", role: "技术对接", note: "对数据安全有顾虑" },
      ],
      risks: ["【模拟】竞品已入场", "【模拟】客户对价格敏感"],
      suggestions: ["【模拟】先解决技术侧安全顾虑", "【模拟】当面确认预算范围"],
      suggestedTalkTracks: ["【模拟】价值引导类话术"],
    }) as T;
  }

  // 环比场景（包含"上一次拜访"字样）
  if (joined.includes("上一次拜访") || joined.includes("环比")) {
    return schema.parse({
      dimensions: {
        需求明确度: "↑",
        技术验证: "↑",
        商务推进: "→",
        决策人支持: "↑",
        风险水平: "→",
        下一步明确度: "↑",
      },
      progress: [
        { content: "【模拟】确定了 POC 场景范围", evidence: { quote: "先做POC看看效果" } },
      ],
      stalled: [{ content: "【模拟】测试数据仍未提供", relatedActionItemId: null }],
      nextFocus: ["【模拟】追问数据提供时间", "【模拟】约决策人确认预算"],
      overallTrend: "推进",
    }) as T;
  }

  // 默认：拜访总结场景
  return schema.parse({
    customerSnapshot: "【模拟】客户处于 POC 验证阶段，态度积极，核心关注数据安全。",
    newNeeds: [
      { content: "【模拟】需要数据本地化部署", evidence: { quote: "数据不能出我们的内网" } },
    ],
    attitudeChanges: [
      { person: "李工", change: "由观望转为配合", evidence: { quote: "李工说可以配合测试" } },
    ],
    commitments: {
      byCustomer: [
        {
          content: "【模拟】下周提供测试数据",
          dueDate: null,
          evidence: { quote: "下周我把测试数据给你们" },
          suggestedRole: "sales",
          suggestedPriority: "normal",
          suggestionReason: "客户事项由销售负责人持续跟进",
          existingItemId: null,
        },
      ],
      byUs: [
        {
          content: "【模拟】本周内提供 POC 方案",
          dueDate: null,
          evidence: { quote: "我们这周把方案发过来" },
          suggestedRole: "sales",
          suggestedPriority: "medium",
          suggestionReason: "方案输出属于销售牵头事项",
          existingItemId: null,
        },
      ],
    },
    riskSignals: [
      { content: "【模拟】竞品已入场", evidence: { quote: "我们也在看另一家的方案" } },
    ],
    stageSuggestion: "POC验证",
    opportunitySignals: {
      budgetConfirmed: false,
      budgetEvidence: null,
      decisionMakerInvolved: false,
      decisionMakerName: null,
      decisionMakerEvidence: null,
      pilotActive: true,
      pilotEvidence: "先做POC看看效果",
      purchaseTimeline: null,
      purchaseTimelineEvidence: null,
      nextAction: "确认预算范围和采购时间",
    },
  }) as T;
}

export function mockChatText(_messages: ChatMessage[]): string {
  return "【模拟】这是一段测试文本。";
}
