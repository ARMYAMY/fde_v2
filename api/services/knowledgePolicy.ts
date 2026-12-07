export type KnowledgeRoute = "sql" | "rag" | "hybrid";
export type StructuredIntent =
  | "overdue_tasks"
  | "stalled_customers"
  | "stage_customers"
  | "overview"
  | null;

/** 与 knowledge_chunks.source_type 的写入值保持一致。 */
export type KnowledgeSourceType =
  | "pain_point"
  | "risk"
  | "ai_opportunity"
  | "faq"
  | "talk_track";

export const KNOWLEDGE_SOURCE_TYPE_LABELS: Record<KnowledgeSourceType, string> = {
  pain_point: "痛点",
  risk: "风险",
  ai_opportunity: "商机 / AI 场景",
  faq: "FAQ",
  talk_track: "话术",
};

const ANALYSIS_PATTERN = /为什么|原因|反馈|顾虑|担心|总结|分析|怎么看|问题是什么|阻碍|风险点/;

export function detectStructuredIntent(query: string): StructuredIntent {
  if (/逾期|到期未完成|超期/.test(query)) return "overdue_tasks";
  if (/超过\s*\d+\s*天|超过一个月|多久没|未拜访|没拜访|没推进|未推进|停滞/.test(query)) {
    return "stalled_customers";
  }
  if (/阶段|试用|商务谈判|需求确认|初次接触|启动|方案设计|实施|验收|运维/.test(query)) {
    return "stage_customers";
  }
  if (/多少|几个|数量|概况|总览/.test(query)) return "overview";
  return null;
}

export function routeKnowledgeQuery(query: string): {
  routeType: KnowledgeRoute;
  intent: StructuredIntent;
} {
  const intent = detectStructuredIntent(query);
  if (!intent) return { routeType: "rag", intent: null };
  return {
    routeType: ANALYSIS_PATTERN.test(query) ? "hybrid" : "sql",
    intent,
  };
}

/**
 * 识别问题要查的知识类型。命中后检索只保留对应 source_type，
 * 避免“问痛点却返回风险/商机”或跨客户混排。
 */
export function detectKnowledgeSourceTypes(query: string): KnowledgeSourceType[] {
  const types: KnowledgeSourceType[] = [];
  if (/痛点|难点|困扰|卡点/.test(query)) types.push("pain_point");
  if (/风险|隐患/.test(query)) types.push("risk");
  if (/商机|机会|ai\s*场景|应用场景|落地场景/i.test(query)) types.push("ai_opportunity");
  if (/faq|常见问题|问答/i.test(query)) types.push("faq");
  if (/话术|沟通脚本|开场白/.test(query)) types.push("talk_track");
  return [...new Set(types)];
}

export function describeKnowledgeSourceTypes(types: KnowledgeSourceType[]): string {
  return types.map((type) => KNOWLEDGE_SOURCE_TYPE_LABELS[type]).join("、");
}

export function parseStalledDays(query: string): number {
  if (/一个月|一月/.test(query)) return 30;
  const match = query.match(/(?:超过|近|最近)?\s*(\d{1,3})\s*天/);
  if (!match) return 30;
  return Math.min(365, Math.max(1, Number(match[1])));
}

const DOMAIN_TERMS = [
  "数据安全",
  "信息安全",
  "客户服务",
  "试用阶段",
  "商务谈判",
  "需求确认",
  "初次接触",
  "方案设计",
  "决策人",
  "采购时间",
  "预算",
  "报价",
  "合同",
  "顾虑",
  "反馈",
  "风险",
  "痛点",
  "商机",
  "机会",
  "场景",
  "话术",
  "FAQ",
  "常见问题",
  "需求",
  "采购",
  "审批",
  "接口",
  "部署",
  "测试",
  "方案",
  "客服",
  "付款",
  "验收",
  "运维",
];

export function extractKnowledgeTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  const terms: string[] = [];
  for (const term of DOMAIN_TERMS) {
    if (normalized.includes(term.toLowerCase())) terms.push(term);
  }

  const latinTerms = normalized.match(/[a-z0-9][a-z0-9._+-]{1,30}/g) ?? [];
  terms.push(...latinTerms);

  const stripped = normalized
    .replace(/哪些客户|哪些|请问|麻烦|帮我|告诉我|是否|有没有|有什么|为什么|怎么样|怎么|相关|情况|信息|资料|一个月/g, " ")
    .replace(/[，。！？、；：,.!?;:()（）[]{}'"“”‘’]/g, " ")
    .split(/\s+/)
    .filter((item) => item.length >= 2 && item.length <= 12);
  terms.push(...stripped);

  // FTS 采用 trigram 分词，中文长片段（如“演示制造企业最关心什么”）无法命中。
  // 对连续 CJK 片段额外生成 3-gram 子词，同时过滤常见问句停用词。
  const STOP_GRAMS = new Set(["什么", "哪个", "哪些", "怎么", "为何", "是否", "可以", "我们", "他们", "目前", "现在", "最近", "关于"]);
  for (const segment of normalized.split(/[^\u4e00-\u9fff]+/)) {
    if (segment.length < 3) continue;
    const grams: string[] = [];
    for (let i = 0; i + 3 <= segment.length; i++) {
      const gram = segment.slice(i, i + 3);
      if (!STOP_GRAMS.has(gram)) grams.push(gram);
    }
    if (grams.length) terms.push(...grams);
  }

  return [...new Set(terms)].slice(0, 16);
}
