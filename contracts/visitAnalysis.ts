import { z } from "zod";

// ── AI 产物 Zod Schema（前后端共用，v2.1）─────────────────
// prompt 版本：每次调整 prompt 模板必须递增，产物可追溯

export const PROMPT_VERSIONS = {
  visitSummary: "visit-summary-v3",
  visitDelta: "visit-delta-v1",
  visitBrief: "visit-brief-v1",
} as const;

// 证据：引文必填；字符偏移由后端反向搜索定位后补充，不由 AI 提供
export const EvidenceSchema = z.object({
  quote: z.string().trim().min(1),
});

export type Evidence = z.infer<typeof EvidenceSchema>;

export const CommitmentSchema = z.object({
  content: z.string(),
  dueDate: z.string().nullable(),
  evidence: EvidenceSchema,
  suggestedRole: z.enum(["sales", "technical", "project_manager", "customer_owner"]),
  suggestedPriority: z.enum(["high", "medium", "normal"]),
  suggestionReason: z.string(),
  // AI 判重：该承诺是否就是已有的某条 action_item（传入已有清单时填写）
  existingItemId: z.number().nullable(),
});

export const VisitSummarySchema = z.object({
  customerSnapshot: z.string(), // 200 字客户现状快照
  newNeeds: z.array(z.object({ content: z.string(), evidence: EvidenceSchema })),
  attitudeChanges: z.array(
    z.object({ person: z.string(), change: z.string(), evidence: EvidenceSchema })
  ),
  commitments: z.object({
    byCustomer: z.array(CommitmentSchema),
    byUs: z.array(CommitmentSchema),
  }),
  riskSignals: z.array(z.object({ content: z.string(), evidence: EvidenceSchema })),
  stageSuggestion: z.string(),
  opportunitySignals: z.object({
    budgetConfirmed: z.boolean(),
    budgetEvidence: z.string().nullable(),
    decisionMakerInvolved: z.boolean(),
    decisionMakerName: z.string().nullable(),
    decisionMakerEvidence: z.string().nullable(),
    pilotActive: z.boolean(),
    pilotEvidence: z.string().nullable(),
    purchaseTimeline: z.string().nullable(),
    purchaseTimelineEvidence: z.string().nullable(),
    nextAction: z.string(),
  }).optional(),
});

export type VisitSummary = z.infer<typeof VisitSummarySchema>;

// AI 抽取候选的类型化载荷。公共候选表通过 type + version 判别，
// 本安全基线只实现行动项，后续类型不能复用或猜测这些专用字段。
export const ActionItemCandidatePayloadSchema = z.object({
  type: z.literal("action_item"),
  version: z.literal(1),
  content: z.string().trim().min(1),
  owner: z.enum(["customer", "us"]),
  dueDate: z.string().nullable(),
  suggestedRole: z
    .enum(["sales", "technical", "project_manager", "customer_owner"])
    .nullable(),
  suggestedPriority: z.enum(["high", "medium", "normal"]).nullable(),
  suggestionReason: z.string().nullable(),
});

export type ActionItemCandidatePayload = z.infer<typeof ActionItemCandidatePayloadSchema>;

// 环比：6 维度分别判断，总评仅作摘要
export const TrendEnum = z.enum(["↑", "→", "↓"]);

export const VisitDeltaSchema = z.object({
  dimensions: z.object({
    需求明确度: TrendEnum,
    技术验证: TrendEnum,
    商务推进: TrendEnum,
    决策人支持: TrendEnum,
    风险水平: TrendEnum,
    下一步明确度: TrendEnum,
  }),
  progress: z.array(z.object({ content: z.string(), evidence: EvidenceSchema })),
  stalled: z.array(
    z.object({
      content: z.string(),
      relatedActionItemId: z.number().nullable(), // 关联到具体承诺
    })
  ),
  nextFocus: z.array(z.string()).max(3),
  overallTrend: z.enum(["推进", "持平", "倒退"]),
});

export type VisitDelta = z.infer<typeof VisitDeltaSchema>;

// ── 拜访前简报 ────────────────────────────────────────────

export const VisitBriefSchema = z.object({
  snapshot: z.string(), // 30 秒看懂现状
  keyPeople: z.array(
    z.object({ name: z.string(), role: z.string(), note: z.string() })
  ),
  // 遗留事项不由 AI 生成，由后端从 action_items 表直接组装（准确可追溯）
  risks: z.array(z.string()),
  suggestions: z.array(z.string()), // 本次拜访建议
  suggestedTalkTracks: z.array(z.string()), // 推荐话术要点
});

export type VisitBrief = z.infer<typeof VisitBriefSchema>;

// ── action_items 事实状态枚举 ─────────────────────────────
// 注意：overdue 是派生状态（open + dueDate < 今天），不入库

export const ACTION_ITEM_STATUSES = ["open", "in_progress", "done", "cancelled", "unknown"] as const;
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];
