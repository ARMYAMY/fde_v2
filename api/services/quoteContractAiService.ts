import { z } from "zod";

import { env } from "../lib/env";
import { auditOpenJiuwenFallback, callOpenJiuwenAgent, OpenJiuwenError } from "../integrations/openjiuwen";
import { resolveContractShortCode, resolveOpenJiuwenConfig } from "./openjiuwenConfig";
import { getQuoteContract } from "./quoteContractService";
import type { ContractActor } from "./quoteContractService";
import type { QuoteContractDocument } from "@contracts/quoteContract";

/**
 * 合同条款 AI 审查（中台 agent 试点）。
 *
 * 边界：只做「条款风险审查」——缺失条款、表述不清、与报价口径不一致；
 * 不改金额、不落任何修改、不承诺商务条款；最终以法务/负责人确定。
 * 发送给 agent 的内容：条款正文 + 对客金额文本（不含客户 PII、内部成本/毛利）。
 */

export const ContractAiReviewInputSchema = z.object({
  contractId: z.number().int().positive(),
});
export type ContractAiReviewInput = z.infer<typeof ContractAiReviewInputSchema>;

export const ContractAiReviewSectionSchema = z.object({
  /** 结论（一句话） */
  conclusion: z.string().min(1).max(600),
  /** 必改项：高风险条款 */
  mustFix: z.array(z.string().min(1).max(300)).max(10).default([]),
  /** 建议补充项 */
  missing: z.array(z.string().min(1).max(300)).max(10).default([]),
  /** 下一步 */
  nextSteps: z.array(z.string().min(1).max(200)).max(6).default([]),
});
export type ContractAiReviewSection = z.infer<typeof ContractAiReviewSectionSchema>;

export const ContractAiReviewResultSchema = z.object({
  source: z.enum(["ai-agent", "rule"]),
  sections: ContractAiReviewSectionSchema,
  agentLatencyMs: z.number().int().min(0).nullable().default(null),
});
export type ContractAiReviewResult = z.infer<typeof ContractAiReviewResultSchema>;

const CLAUSE_LABELS: Array<{ key: keyof QuoteContractDocument["content"]["clauses"]; label: string }> = [
  { key: "purchaseService", label: "采购及服务内容" },
  { key: "serviceTerm", label: "服务期限" },
  { key: "payment", label: "价款及支付" },
  { key: "acceptance", label: "服务验收与异议" },
  { key: "intellectualProperty", label: "所有权和知识产权" },
  { key: "confidentialityCompliance", label: "保密及合规" },
  { key: "liability", label: "违约责任" },
  { key: "forceMajeure", label: "免责条款" },
  { key: "disputeResolution", label: "争议解决" },
  { key: "effectiveness", label: "生效和变更" },
  { key: "otherTerms", label: "其他约定" },
];

/** 从 agent 自由文本解析四个小节（结论 / 必改 / 缺失 / 下一步）；兼容小节关键词出现在任意位置。 */
export function parseContractReview(raw: string): ContractAiReviewSection {
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .replace(/\*\*/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/(结论|总体结论|必改项|必须改|缺失项|建议补充|下一步|后续动作)：/g, "\n$1：")
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean);

  const buckets: Record<"conclusion" | "mustFix" | "missing" | "nextSteps", string[]> = {
    conclusion: [], mustFix: [], missing: [], nextSteps: [],
  };
  let section: keyof typeof buckets = "conclusion";

  const pushItems = (key: keyof typeof buckets, text: string) => {
    const body = text.replace(/^[-*·•\s]+/, "").trim();
    if (body.length < 4) return;
    // 同一行里用「；」串了多条时按分号拆开，保持每条 ≤300 字
    const parts = body.length > 140 ? body.split(/；/).map(part => part.trim()).filter(Boolean) : [body];
    for (const part of parts) {
      if (buckets[key].length >= 10) break;
      buckets[key].push(part.slice(0, 300));
    }
  };

  for (const line of cleaned) {
    if (/^(结论|总体结论)([：:]|\s|$)/.test(line)) {
      section = "conclusion";
      pushItems(section, line.replace(/^(总体结论|结论)：/, ""));
      continue;
    }
    if (/^(必改项|必须改)([：:]|\s|$)/.test(line)) {
      section = "mustFix";
      pushItems(section, line.replace(/^(必改项|必须改)：/, ""));
      continue;
    }
    if (/^(缺失项|建议补充)([：:]|\s|$)/.test(line)) {
      section = "missing";
      pushItems(section, line.replace(/^(缺失项|建议补充)：/, ""));
      continue;
    }
    if (/^(下一步|后续动作)([：:]|\s|$)/.test(line)) {
      section = "nextSteps";
      pushItems(section, line.replace(/^(下一步|后续动作)：/, ""));
      continue;
    }
    pushItems(section, line);
  }

  const conclusion = buckets.conclusion.join(" ").slice(0, 600);
  return {
    conclusion: conclusion || raw.replace(/\s+/g, " ").slice(0, 600) || "AI 未给出明确结论，请人工复核。",
    mustFix: buckets.mustFix.slice(0, 10),
    missing: buckets.missing.slice(0, 10),
    nextSteps: buckets.nextSteps.slice(0, 6),
  };
}

/** 规则兜底：按条款正文长度/占位符给出确定性检查项（不编造内容）。 */
export function ruleContractReview(doc: QuoteContractDocument): ContractAiReviewSection {
  const missing: string[] = [];
  const mustFix: string[] = [];
  for (const { key, label } of CLAUSE_LABELS) {
    const body = doc.content.clauses[key] ?? "";
    if (body.trim().length < 20) missing.push(`${label}：正文过短或缺失，建议补充。`);
    if (/________|（待定）|待补充|TODO/i.test(body)) mustFix.push(`${label}：存在未填写的占位符，签署前必须补齐。`);
  }
  return {
    conclusion: missing.length || mustFix.length
      ? `条款完整性检查发现 ${mustFix.length} 处必须补齐、${missing.length} 处建议补充；AI 中台暂不可用，先按规则清单处理，最终以法务复核为准。`
      : "条款结构未见明显缺失；AI 中台暂不可用，以下为规则检查结果，最终以法务复核为准。",
    mustFix: mustFix.slice(0, 10),
    missing: missing.slice(0, 10),
    nextSteps: ["核对付款节点、验收标准、质保范围与报价口径是否一致。", "补齐占位符后交法务复核，再走定稿流程。"],
  };
}

function buildClauseDigest(doc: QuoteContractDocument): string {
  return CLAUSE_LABELS
    .map(({ key, label }) => `${label}：${(doc.content.clauses[key] ?? "").replace(/\s+/g, " ").slice(0, 240)}`)
    .join("\n");
}

async function reviewWithAgent(doc: QuoteContractDocument, signal?: AbortSignal): Promise<ContractAiReviewResult | null> {
  if (!env.featureOpenjiuwenAgent) return null;
  try {
    const base = resolveOpenJiuwenConfig();
    if (!base) return null;
    const config = {
      ...base,
      // 合同审查默认复用报价 agent（已验证可用），库/独立渠道可覆盖
      shortCode: resolveContractShortCode() ?? base.shortCode,
    };
    const query =
      `这是一份服务销售合同草稿的条款正文（金额来自报价系统，禁止改动；客户名称不提供）：\n${buildClauseDigest(doc)}\n\n` +
      `对客金额口径：未税 ${doc.amounts.subtotalText}，税额 ${doc.amounts.taxText}，含税总价 ${doc.amounts.totalText}（${doc.amounts.totalChinese}），币种 ${doc.amounts.currency}。\n\n` +
      `请只做条款风险审查，按下面四节输出纯文本（不要 Markdown 表格、不要编号列表符号，每行一条）：\n` +
      `结论：一句话总体判断（是否可签、几处必改）。\n` +
      `必改项：高风险条款，每条格式「条款名：问题→原因」。\n` +
      `缺失项：建议补充的条款或表述。\n` +
      `下一步：1-3 条具体动作，最后交给法务/负责人确定。\n` +
      `硬规则：不改金额、不编造条款、不承诺商务条件、不引用未提供的历史案例。`;
    const reply = await callOpenJiuwenAgent(config, query, { signal, channel: "contract_review" });
    const sections = parseContractReview(reply.text);
    return ContractAiReviewResultSchema.parse({ source: "ai-agent", sections, agentLatencyMs: reply.latencyMs });
  } catch (error) {
    if (signal?.aborted) throw error;
    auditOpenJiuwenFallback(error, "contract_review", { shortCode: resolveContractShortCode() ?? "" });
    console.warn(JSON.stringify({
      event: "oj_agent_fallback",
      channel: "contract_review",
      kind: error instanceof OpenJiuwenError ? error.kind : "unknown",
      message: (error as Error)?.message?.slice(0, 120) ?? String(error).slice(0, 120),
    }));
    return null;
  }
}

export async function reviewContractClauses(actor: ContractActor, input: ContractAiReviewInput, opts: { signal?: AbortSignal; document?: QuoteContractDocument } = {}): Promise<ContractAiReviewResult> {
  const parsed = ContractAiReviewInputSchema.parse(input);
  const doc = opts.document ?? await getQuoteContract(actor, parsed.contractId);
  const agentResult = await reviewWithAgent(doc, opts.signal);
  if (agentResult) return agentResult;
  return { source: "rule", sections: ruleContractReview(doc), agentLatencyMs: null };
}
