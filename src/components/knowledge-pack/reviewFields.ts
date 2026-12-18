export type ReviewPath = readonly (string | number)[];

const categories = [
  { id: "summary", label: "本次摘要", keys: ["customer_summary", "one_minute_brief", "meeting_context", "customerSnapshot", "stageSuggestion"] },
  { id: "profile", label: "客户画像与联系人", keys: ["customer_profile", "stakeholders"] },
  { id: "needs", label: "业务痛点与场景", keys: ["business_pain_points", "ai_opportunities", "priority_poc_scenarios", "newNeeds", "opportunitySignals"] },
  { id: "communication", label: "沟通与行动", keys: ["communication_strategy", "visit_playbook", "talk_tracks", "faq", "attitudeChanges", "commitments"] },
  { id: "risks", label: "风险与待确认", keys: ["risks", "open_questions", "riskSignals"] },
  { id: "learning", label: "培训与术语", keys: ["training_path", "glossary"] },
];

const labels: Record<string, string> = {
  customerSnapshot: "客户现状摘要", stageSuggestion: "阶段建议", newNeeds: "新增需求", attitudeChanges: "态度变化",
  commitments: "拜访承诺", byCustomer: "客户承诺", byUs: "我方承诺", riskSignals: "风险信号", opportunitySignals: "商机信号",
  content: "内容", person: "人员", change: "变化", dueDate: "截止日期", suggestedRole: "建议角色",
  suggestedPriority: "建议优先级", suggestionReason: "建议原因", existingItemId: "已有行动项引用",
  budgetConfirmed: "预算已确认", budgetEvidence: "预算来源依据", decisionMakerInvolved: "决策人已参与",
  decisionMakerName: "决策人", decisionMakerEvidence: "决策人来源依据", pilotActive: "正在试点", pilotEvidence: "试点来源依据",
  purchaseTimeline: "采购时间", purchaseTimelineEvidence: "采购时间来源依据", nextAction: "下一步行动",
  customer_summary: "客户摘要", one_minute_brief: "一分钟速览", meeting_context: "会议背景",
  customer_profile: "客户画像", stakeholders: "关键联系人", business_pain_points: "业务痛点",
  ai_opportunities: "AI 机会", priority_poc_scenarios: "优先验证场景", communication_strategy: "沟通策略",
  visit_playbook: "拜访行动", talk_tracks: "沟通话术", faq: "常见问答", training_path: "培训路径",
  glossary: "术语", risks: "风险", open_questions: "待确认事项", name: "名称", industry: "行业",
  ai_maturity: "AI 成熟度", core_business: "核心业务", key_constraints: "关键约束", size: "企业规模",
  location: "所在地", regions: "覆盖区域", current_tools: "现有工具", known_projects: "已知项目",
  role: "角色", speaker: "说话人", influence: "影响力", attitude: "态度", concerns: "关注事项",
  evidence: "来源依据", quote: "原文引述", conclusion: "解读", pain: "痛点描述", impact: "业务影响",
  urgency: "紧急程度", scenario: "应用场景", type: "类型", priority: "优先级", value: "预期价值",
  difficulty: "实施难度", risk: "风险说明", goal: "验证目标", success_criteria: "成功标准", steps: "实施步骤",
  key_points: "关键要点", likely_questions: "可能的问题", core_message: "核心信息", main_line: "沟通主线",
  avoid_topics: "避免话题", recommended_approach: "建议方法", best_message: "建议话术", opening_script: "开场话术",
  pre_meeting: "拜访前", post_meeting: "拜访后", background_to_read: "需了解背景", cases_to_prepare: "需准备案例",
  demos_to_prepare: "需准备演示", questions_to_confirm: "需确认问题", materials_to_bring: "需携带材料",
  action_24h: "24 小时内行动", action_3d: "三天内行动", next_meeting_goal: "下次会议目标",
  needs_customer: "需客户配合", needs_internal: "需内部准备", scene: "使用场景", script: "话术内容",
  intent: "意图", question: "问题", answer: "回答", needs_internal_confirmation: "需要内部确认",
  quick_start: "快速入门", learning_goals: "学习目标", deep_dive: "深入学习", recommended_order: "学习顺序",
  practice_scenarios: "练习场景", term: "术语", definition: "定义", level: "风险等级", category: "类别",
  mitigation: "应对措施", why_it_matters: "重要性", confidence: "可信度", source: "来源", sources: "来源",
};

export function reviewLabel(key: string) { return Object.hasOwn(labels, key) ? labels[key] : key; }
export function reviewPathKey(path: ReviewPath) { return JSON.stringify(path); }
export function reviewRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function reviewSections(value: object) {
  const keys = Object.keys(value);
  const known = new Set(categories.flatMap(category => category.keys));
  const sections = categories.map(category => ({ ...category, keys: category.keys.filter(key => Object.hasOwn(value, key)) }))
    .filter(category => category.keys.length > 0);
  const extras = keys.filter(key => !known.has(key));
  if (extras.length) sections.push({ id: "other", label: "其他资料", keys: extras });
  return sections;
}

/** Copy only the edited path. Unknown fields, array order and primitive types stay intact. */
export function replaceReviewField<T extends object>(root: T, path: ReviewPath, next: string | number | boolean): T {
  if (!path.length) throw Error("不能替换整份知识包");
  function replace(current: unknown, depth: number): unknown {
    if (depth === path.length) {
      if (typeof current !== typeof next || (typeof next === "number" && !Number.isFinite(next)))
        throw Error("编辑值类型不匹配");
      return next;
    }
    const key = path[depth];
    if (Array.isArray(current) && typeof key === "number" && Number.isInteger(key) && key >= 0 && key < current.length) {
      return current.map((item, index) => index === key ? replace(item, depth + 1) : item);
    }
    if (reviewRecord(current) && typeof key === "string" && Object.hasOwn(current, key)) {
      return { ...current, [key]: replace(current[key], depth + 1) };
    }
    throw Error("编辑字段已变化，请重新核对");
  }
  return replace(root, 0) as T;
}

export function invalidReviewNumbers(drafts: Record<string, string>) {
  return Object.values(drafts).some(value => !value.trim() || !Number.isFinite(Number(value)));
}

export function reviewOptions(path: ReviewPath): readonly string[] | null {
  const [section] = path, field = path.at(-1);
  if (field === "suggestedRole") return ["sales", "technical", "project_manager", "customer_owner"];
  if (field === "suggestedPriority") return ["high", "medium", "normal"];
  if ((section === "risks" && field === "level") || (section === "faq" && field === "risk") ||
      (section === "stakeholders" && field === "influence") ||
      (section === "business_pain_points" && field === "urgency") || field === "confidence") return ["high", "medium", "low"];
  if (section === "ai_opportunities" && field === "priority") return ["P0", "P1", "P2", "P3"];
  if (section === "ai_opportunities" && field === "type") return ["explicit", "potential"];
  if (section === "talk_tracks" && field === "type") return ["value_guidance", "tech_explanation", "risk_clarification", "objection_handling", "next_step"];
  return null;
}

export function reviewSourcePath(path: ReviewPath) {
  return path.some(key => typeof key === "string" && (["evidence", "source", "sources", "materialVersion", "material_version", "existingItemId"].includes(key) || key.endsWith("Evidence")));
}
