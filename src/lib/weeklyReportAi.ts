import { DEFAULT_TEXT_MODEL } from "@contracts/textModel";
// Weekly Report AI helper — builds prompts and calls the shared text model
// Mirrors the pattern in senseaudio.ts but for weekly report generation

import { chatCompletionStream } from './senseaudio';

// ── Types ────────────────────────────────────────────────

export interface AggregatedWeekData {
  weekStart: string;
  customers: Array<{
    id: number;
    name: string;
    industry: string | null;
    includeReasons?: Array<'new_visit' | 'has_progress'>;
    stageName: string | null;
    stageColor: string | null;
    summary: string | null;
    visitNumber: number | null;
    visitPurpose: string | null;
    weeklyProgress: {
      customerDynamic: string | null;
      ourAction: string | null;
      nextPlan: string | null;
      blockers: string | null;
      resolution: string | null;
    } | null;
    milestones: Array<{
      title: string;
      date: string;
      status: string;
      note: string | null;
    }>;
    risks: Array<{
      risk: string;
      level: string;
      category: string;
      mitigation: string | null;
    }>;
    openQuestions: Array<{ question: string }>;
    staffCount: number;
  }>;
  newTalkTracks: Array<{
    scene: string | null;
    script: string;
    type: string;
    customerName: string;
  }>;
  totalCustomers: number;
  totalStaff: number;
  newVisitCount?: number;
  progressCount?: number;
  selectionMode?: 'scoped' | 'all';
}

export interface WeeklyReportContent {
  workSummary: {
    customerVisits: string[];
    communications: string[];
    projectAdvancement: string[];
    opportunityTracking: string[];
  };
  projectDetails: Array<{
    customerName: string;
    currentPhase: string;
    progress: string;
    milestones: string;
    blockers: string;
    resolution: string;
  }>;
  opportunityResults: {
    newCustomers: string[];
    newTalkTracks: string[];
    sedimentedExperience: string[];
    potentialOpportunities: string[];
  };
  risksAndIssues: {
    businessIssues: string[];
    projectRisks: string[];
    pendingCoordination: string[];
  };
  nextWeekPlan: {
    goals: string[];
    keyActions: string[];
    focusAreas: string[];
  };
}

// ── Build full report prompt ─────────────────────────────

export function buildFullReportPrompt(data: AggregatedWeekData): string {
  const customerSummaries = data.customers.map(c => {
    const parts: string[] = [`【客户：${c.name}】`];
    if (c.industry) parts.push(`行业：${c.industry}`);
    if (c.stageName) parts.push(`阶段：${c.stageName}`);
    if (c.summary) parts.push(`简介：${c.summary}`);
    if (c.visitNumber) parts.push(`第${c.visitNumber}次拜访`);
    if (c.visitPurpose) parts.push(`拜访目的：${c.visitPurpose}`);
    if (c.staffCount > 0) parts.push(`参与人员：${c.staffCount}人`);

    if (c.weeklyProgress) {
      if (c.weeklyProgress.customerDynamic) parts.push(`客户动态：${c.weeklyProgress.customerDynamic}`);
      if (c.weeklyProgress.ourAction) parts.push(`我方行动：${c.weeklyProgress.ourAction}`);
      if (c.weeklyProgress.nextPlan) parts.push(`下周计划：${c.weeklyProgress.nextPlan}`);
      if (c.weeklyProgress.blockers) parts.push(`本周卡点：${c.weeklyProgress.blockers}`);
      if (c.weeklyProgress.resolution) parts.push(`卡点解决进展：${c.weeklyProgress.resolution}`);
    }

    if (c.milestones.length > 0) {
      parts.push(`里程碑：${c.milestones.map(m => `${m.title}(${m.date}, ${m.status})`).join('; ')}`);
    }

    if (c.risks.length > 0) {
      parts.push(`风险项：${c.risks.map(r => `${r.risk}(${r.level})`).join('; ')}`);
    }

    if (c.openQuestions.length > 0) {
      parts.push(`待确认问题：${c.openQuestions.map(q => q.question).join('; ')}`);
    }

    return parts.join('\n');
  }).join('\n\n');

  const newTalkTracksSummary = data.newTalkTracks.length > 0
    ? data.newTalkTracks.map(t => `- 场景：${t.scene || '未指定'} | 类型：${t.type} | 客户：${t.customerName}\n  内容：${t.script}`).join('\n')
    : '本周无新增话术';

  return `你是一名资深 FDE 团队管理助手和业务分析师。请基于以下本周团队业务数据，生成一份结构化的全团队周报。

【本周数据概览】
- 周起始日期：${data.weekStart}
- 本周覆盖客户数：${data.totalCustomers}（仅包含有新拜访或有项目进展的客户）
- 参与项目的 FDE 人数：${data.totalStaff}

【各客户本周详情】
${customerSummaries}

【本周新增话术】
${newTalkTracksSummary}

请按以下 JSON 结构输出周报内容。所有内容使用中文。

{
  "workSummary": {
    "customerVisits": ["本周拜访的客户及主要交流内容"],
    "communications": ["与客户的对接沟通事项"],
    "projectAdvancement": ["各项目推进的关键动作"],
    "opportunityTracking": ["商机跟进情况"]
  },
  "projectDetails": [
    {
      "customerName": "客户名称",
      "currentPhase": "当前阶段",
      "progress": "本周完成情况",
      "milestones": "节点进度",
      "blockers": "现存卡点",
      "resolution": "解决进展"
    }
  ],
  "opportunityResults": {
    "newCustomers": ["本周新增客户"],
    "newTalkTracks": ["本周新增话术摘要"],
    "sedimentedExperience": ["沉淀的经验教训"],
    "potentialOpportunities": ["发现的潜在商机"]
  },
  "risksAndIssues": {
    "businessIssues": ["本周业务问题"],
    "projectRisks": ["项目风险"],
    "pendingCoordination": ["待协调事项"]
  },
  "nextWeekPlan": {
    "goals": ["下周目标"],
    "keyActions": ["关键动作"],
    "focusAreas": ["重点关注领域"]
  }
}

【严格要求】
1. 只基于提供的数据输出，不要编造。
2. 如果某项数据缺失，使用空数组 []。
3. 输出合法 JSON，JSON 前后不要加任何说明文字或 markdown 标记。
4. workSummary 各字段尽量从客户动态和我方行动中提取具体内容。
5. projectDetails 为上方列出的每一个客户生成明细，不要遗漏，也不要提及未列出的客户。
6. projectDetails 中每个客户的 blockers 和 resolution 必须严格取自该客户本周进展中填写的"本周卡点"和"卡点解决进展"内容，不得从风险项或其他信息中推测编造；客户未填写卡点时 blockers 填"本周无卡点"，未填写解决进展时 resolution 填"暂无"。风险项数据仅用于 risksAndIssues 部分。
7. nextWeekPlan 要结合本周进度、卡点和风险，给出有针对性的下周推进计划。
8. opportunityResults.newTalkTracks 只需摘要，不需要完整话术文本。
9. 周报内容只围绕上方提供的客户展开，禁止提及或推测任何其他客户的情况。`;
}

// ── Build section regeneration prompt ────────────────────

export function buildSectionPrompt(
  data: AggregatedWeekData,
  sectionKey: string,
): string {
  const customerSummaries = data.customers.map(c => {
    const parts: string[] = [`【客户：${c.name}】`];
    if (c.stageName) parts.push(`阶段：${c.stageName}`);
    if (c.weeklyProgress) {
      if (c.weeklyProgress.customerDynamic) parts.push(`客户动态：${c.weeklyProgress.customerDynamic}`);
      if (c.weeklyProgress.ourAction) parts.push(`我方行动：${c.weeklyProgress.ourAction}`);
      if (c.weeklyProgress.nextPlan) parts.push(`下周计划：${c.weeklyProgress.nextPlan}`);
      if (c.weeklyProgress.blockers) parts.push(`本周卡点：${c.weeklyProgress.blockers}`);
      if (c.weeklyProgress.resolution) parts.push(`卡点解决进展：${c.weeklyProgress.resolution}`);
    }
    if (c.milestones.length > 0) {
      parts.push(`里程碑：${c.milestones.map(m => `${m.title}(${m.date}, ${m.status})`).join('; ')}`);
    }
    if (c.risks.length > 0) {
      parts.push(`风险项：${c.risks.map(r => `${r.risk}(${r.level})`).join('; ')}`);
    }
    return parts.join('\n');
  }).join('\n\n');

  const sectionSchemas: Record<string, string> = {
    workSummary: `{ "workSummary": { "customerVisits": [...], "communications": [...], "projectAdvancement": [...], "opportunityTracking": [...] } }`,
    projectDetails: `{ "projectDetails": [{ "customerName": "...", "currentPhase": "...", "progress": "...", "milestones": "...", "blockers": "...", "resolution": "..." }] }`,
    opportunityResults: `{ "opportunityResults": { "newCustomers": [...], "newTalkTracks": [...], "sedimentedExperience": [...], "potentialOpportunities": [...] } }`,
    risksAndIssues: `{ "risksAndIssues": { "businessIssues": [...], "projectRisks": [...], "pendingCoordination": [...] } }`,
    nextWeekPlan: `{ "nextWeekPlan": { "goals": [...], "keyActions": [...], "focusAreas": [...] } }`,
  };

  const schema = sectionSchemas[sectionKey] || '{}';

  return `你是一名资深 FDE 团队管理助手。请只重新生成周报中的 "${sectionKey}" 部分。

【本周数据】
${customerSummaries}

请只输出包含 "${sectionKey}" 的 JSON 对象，格式如下：
${schema}

【严格要求】
1. 只输出 JSON，不要加任何说明文字或 markdown 标记。
2. 只包含 "${sectionKey}" 字段，不要输出其他 section。
3. 内容要基于本周数据，有针对性。
4. 若生成 projectDetails：每个客户的 blockers 和 resolution 必须严格取自该客户本周进展中填写的"本周卡点"和"卡点解决进展"内容，不得从风险项推测编造；客户未填写时分别填"本周无卡点"和"暂无"。`;
}

// ── Call SenseAudio API ──────────────────────────────────

export async function generateWeeklyReport(
  data: AggregatedWeekData,
  onProgress?: (accumulated: string) => void,
  signal?: AbortSignal,
): Promise<WeeklyReportContent> {
  const prompt = buildFullReportPrompt(data);

  const { content } = await chatCompletionStream(
    [{ role: 'user', content: prompt }],
    { model: DEFAULT_TEXT_MODEL, temperature: 0.3, maxTokens: 32768, onProgress, signal },
  );

  // Parse JSON from response
  let parsed: WeeklyReportContent | null = null;

  // Try markdown code block
  const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[1]);
    } catch { /* continue */ }
  }

  // Try to find JSON between curly braces
  if (!parsed) {
    const braceMatch = content.match(/\{[\s\S]*\}/);
    if (braceMatch) {
      try {
        parsed = JSON.parse(braceMatch[0]);
      } catch { /* continue */ }
    }
  }

  // Try the entire response
  if (!parsed) {
    try {
      parsed = JSON.parse(content.trim());
    } catch {
      throw new Error('AI 返回的内容无法解析为有效 JSON。请重试。');
    }
  }

  return parsed!;
}

export async function regenerateSection(
  data: AggregatedWeekData,
  sectionKey: string,
): Promise<Record<string, unknown>> {
  const prompt = buildSectionPrompt(data, sectionKey);

  const { content } = await chatCompletionStream(
    [{ role: 'user', content: prompt }],
    { model: DEFAULT_TEXT_MODEL, temperature: 0.3, maxTokens: 8192 },
  );

  // Parse JSON from response
  let parsed: Record<string, unknown> | null = null;

  const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[1]);
    } catch { /* continue */ }
  }

  if (!parsed) {
    const braceMatch = content.match(/\{[\s\S]*\}/);
    if (braceMatch) {
      try {
        parsed = JSON.parse(braceMatch[0]);
      } catch { /* continue */ }
    }
  }

  if (!parsed) {
    try {
      parsed = JSON.parse(content.trim());
    } catch {
      throw new Error('AI 返回的内容无法解析为有效 JSON。请重试。');
    }
  }

  return parsed!;
}
