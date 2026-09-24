/**
 * api/prompts/visitBrief.ts — 拜访前简报 prompt 模板（v2.1）
 * 修改模板时必须同步递增 contracts/visitAnalysis.ts 中的 PROMPT_VERSIONS
 */
import type { ChatMessage } from "../lib/llm";

const BRIEF_SYSTEM = `你是一名资深售前顾问助手，负责在拜访客户前生成一页式简报。

严格要求：
1. 只输出一个 JSON 对象，不要输出任何其他文字
2. 所有内容只能基于提供的材料，不得编造；材料没有的信息就留空数组
3. 标注为【人工确认】的内容优先级最高，AI 推断的内容需保持谨慎表述
4. snapshot 控制在 150 字以内，让拜访者 30 秒看懂现状

JSON 结构：
{
  "snapshot": "string",
  "keyPeople": [{"name": "string", "role": "string", "note": "string"}],
  "risks": ["string"],
  "suggestions": ["string"],
  "suggestedTalkTracks": ["string"]
}`;

export interface BriefInput {
  customerName: string;
  industry?: string | null;
  visitCount: number;
  latestSummary?: string | null; // 最近一次总结（人工确认优先）
  stakeholders: { role: string; speaker: string | null; attitude: string | null }[];
  risks: { risk: string; level: string }[];
  painPoints: { pain: string; urgency: string }[];
  openItems: { content: string; owner: string; dueDate: string | null; overdueDays: number | null }[];
  talkTracks: { scene: string | null; script: string }[];
  opportunities: { scenario: string; priority: string }[];
}

export function buildBriefPrompt(input: BriefInput): ChatMessage[] {
  const section = (title: string, lines: string[]) =>
    lines.length > 0 ? `【${title}】\n${lines.join("\n")}` : `【${title}】\n  （无）`;

  return [
    { role: "system", content: BRIEF_SYSTEM },
    {
      role: "user",
      content: `客户：${input.customerName}${input.industry ? `（${input.industry}）` : ""}，即将迎来第 ${input.visitCount + 1} 次拜访。

${section("最近一次拜访总结", input.latestSummary ? [input.latestSummary] : [])}

${section(
  "关键人",
  input.stakeholders.map(
    (s) => `  - ${s.speaker || "未知姓名"}（${s.role}）${s.attitude ? `，态度：${s.attitude}` : ""}`
  )
)}

${section(
  "未兑现/进行中承诺（简报中请提醒拜访者）",
  input.openItems.map(
    (i) =>
      `  - (${i.owner === "us" ? "我方承诺" : "客户承诺"}) ${i.content}${i.dueDate ? `（截止 ${i.dueDate}${i.overdueDays != null && i.overdueDays > 0 ? `，已逾期 ${i.overdueDays} 天` : ""}）` : ""}`
  )
)}

${section("风险项", input.risks.map((r) => `  - [${r.level}] ${r.risk}`))}

${section("业务痛点", input.painPoints.map((p) => `  - [${p.urgency}] ${p.pain}`))}

${section("商机场景", input.opportunities.map((o) => `  - [${o.priority}] ${o.scenario}`))}

${section("已有话术", input.talkTracks.map((t) => `  - ${t.scene || "通用"}：${t.script.slice(0, 80)}`))}

请生成拜访简报 JSON。`,
    },
  ];
}
