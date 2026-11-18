/**
 * openJiuwen 知识库 AI 动作层（层③）：起草 / 审查 / 试算。
 *
 * 全部为「建议生成器」：产出结构化建议供人工复核，不落库、不推进状态、
 * 不绕过现有审批与金额规则（试算的钱由层②已定的确定性计价函数给出）。
 *
 * 出域边界与层②一致：
 * - 起草/审查给模型的上下文一律走知识库脱敏快照（客户别名、金额档、无单号无 PII）；
 * - 试算在服务端用确定性公式算钱，模型只做汇总性文字，不接触内部核算字段；
 * - 失败/超时抛结构化错误或降级为规则检查，绝不静默编造。
 */
import { z } from "zod";
import { getSqliteClient } from "../queries/connection";
import { chatJson, chatText, LlmError } from "../lib/llm";
import { embedQuery, cosineSimilarity, rerankDocuments, RetrievalError } from "../integrations/sensetimeRetrieval";
import { listChunks, type ChunkRow } from "./openjiuwenKbStore";
import { customerAliasOf, scrubForContext, amountBandOf } from "./openjiuwenKbSanitizer";
import type { QuoteBreakdown } from "@contracts/quote";
import type { BuilderItem } from "@contracts/builder";
import { computeBuilderQuote } from "@contracts/builder";
import { containsInternalTerm, sanitizeCustomerText, INTERNAL_TERMS } from "./quoteConfirmationRules";

const MAX_CANDIDATES = 8;
const TOP_K = 4;
const MAX_ITEMS = 12;
const PROMPT_MAX_CHARS = 8_000;

// ───────────────────────────────────────────────────────────────────
// 通用：知识库检索上下文（复用层②的向量召回与降级，不重写地基）
// ───────────────────────────────────────────────────────────────────

export type KbCitation = {
  docKey: string;
  sourceType: string;
  quoteId: number | null;
  contractId: number | null;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  customerName: string | null;
  customerAlias: string;
  status: string;
  amountBandLabel: string;
  occurredAtMs: number;
};

type KbContext = {
  citations: KbCitation[];
  contextText: string;
  degraded?: "embedding" | "rerank" | "empty";
};

type DbDocRow = {
  docKey: string;
  quoteNo: string | null;
  contractNo: string | null;
  title: string;
  customerName: string | null;
  customerAlias: string;
  quoteId: number | null;
  contractId: number | null;
};

function docRows(): Map<string, DbDocRow> {
  const rows = getSqliteClient()
    .prepare(
      "SELECT doc_key AS docKey, quote_no AS quoteNo, contract_no AS contractNo, title, customer_name AS customerName, customer_alias AS customerAlias, quote_id AS quoteId, contract_id AS contractId FROM openjiuwen_kb_docs"
    )
    .all() as DbDocRow[];
  return new Map(rows.map(row => [row.docKey, row]));
}

/** 向量 + 重排检索；逐级降级（同层②口径），返回脱敏上下文与内部引用清单。 */
async function kbContext(
  query: string,
  opts: { userId: number; customerGroupId?: number | null; customerAlias?: string | null; excludeQuoteId?: number | null; excludeDocKeys?: string[] }
): Promise<KbContext> {
  const docs = docRows();
  const pool = listChunks({
    customerGroupId: opts.customerGroupId ?? null,
    customerNameAlias: opts.customerAlias ?? null,
    excludeQuoteId: opts.excludeQuoteId ?? null,
  });
  if (!pool.length) return { citations: [], contextText: "", degraded: "empty" };

  let candidates: Array<{ chunk: ChunkRow; score: number }> = [];
  let degraded: KbContext["degraded"];
  try {
    const embedded = await embedQuery(query, { userId: opts.userId });
    candidates = pool
      .map(chunk => ({ chunk, score: cosineSimilarity(embedded.vector, chunk.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CANDIDATES);
  } catch (error) {
    if (!(error instanceof RetrievalError)) throw error;
    degraded = "embedding";
    candidates = pool.slice(0, MAX_CANDIDATES).map(chunk => ({ chunk, score: 0.4 }));
  }

  if (candidates.length > 1) {
    try {
      const reranked = await rerankDocuments(query, candidates.map(item => item.chunk.text), { userId: opts.userId, topN: TOP_K });
      candidates = reranked.map(item => ({ chunk: candidates[item.index]!.chunk, score: item.score })).slice(0, TOP_K);
    } catch (error) {
      if (!(error instanceof RetrievalError)) throw error;
      degraded = degraded ?? "rerank";
    }
  }

  const seen = new Set(opts.excludeDocKeys ?? []);
  const contextParts: string[] = [];
  const citations: KbCitation[] = [];
  for (const item of candidates.slice(0, TOP_K)) {
    if (seen.has(item.chunk.docKey)) continue;
    seen.add(item.chunk.docKey);
    const doc = docs.get(item.chunk.docKey) ?? null;
    const body = scrubForContext(item.chunk.text, item.chunk.customerAlias, doc?.customerName ?? null);
    contextParts.push(body.slice(0, 1_500));
    citations.push({
      docKey: item.chunk.docKey,
      sourceType: item.chunk.sourceType,
      quoteId: item.chunk.quoteId,
      contractId: item.chunk.contractId,
      quoteNo: doc?.quoteNo ?? null,
      contractNo: doc?.contractNo ?? null,
      title: doc?.title ?? item.chunk.text.split("\n")[0]?.replace(/^#\s*/, "") ?? "",
      customerName: doc?.customerName ?? null,
      customerAlias: item.chunk.customerAlias,
      status: item.chunk.status,
      amountBandLabel: item.chunk.amountBandLabel,
      occurredAtMs: item.chunk.occurredAtMs,
    });
  }
  return { citations, contextText: contextParts.join("\n\n").slice(0, PROMPT_MAX_CHARS), degraded };
}

/** AI 输出兜底过滤：任何夹带内部核算语义的句子替换为安全口径（沿用确认单规则）。 */
function scrubAiText(text: string): string {
  return containsInternalTerm(text) ? sanitizeCustomerText(text) : text;
}

// ───────────────────────────────────────────────────────────────────
// 1. AI 起草：基于知识库历史报价生成草稿建议（不落库）
// ───────────────────────────────────────────────────────────────────

const DraftItemSchema = z.object({
  kind: z.enum(["custom", "training", "outsourcing", "hardware"]),
  name: z.string().trim().min(1).max(200),
  note: z.string().trim().min(1).max(400),
  roleId: z.string().trim().max(80),
  days: z.number().min(0).max(10_000),
  headcount: z.number().int().min(0).max(1_000),
  months: z.number().int().min(0).max(120),
  evidence: z.array(z.string().trim().min(1).max(500)).min(1).max(3),
}).strict();

const DraftProposalSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1_200),
  items: z.array(DraftItemSchema).min(1).max(MAX_ITEMS),
  assumptions: z.array(z.string().trim().min(1).max(500)).max(20),
  questions: z.array(z.string().trim().min(1).max(500)).max(20),
  historicalPatterns: z.array(z.string().trim().min(1).max(400)).max(8),
}).strict();

export type KbDraftItem = z.infer<typeof DraftItemSchema>;

export type KbDraftResult = {
  source: "kb" | "empty";
  proposal: {
    title: string;
    summary: string;
    items: Array<KbDraftItem & { suggestedDays: number | null }>;
    assumptions: string[];
    questions: string[];
    historicalPatterns: string[];
  };
  citations: KbCitation[];
  degraded?: KbContext["degraded"];
  latencyMs: number;
};

export async function draftWithKb(input: {
  requirement: string;
  customerName?: string | null;
  customerGroupId?: number | null;
  catalogRoles: Array<{ id: string; name: string; description?: string }>;
  userId: number;
  signal?: AbortSignal;
  operationTimeoutMs?: number;
}): Promise<KbDraftResult> {
  const started = Date.now();
  const requirement = input.requirement.trim().slice(0, 4_000);
  if (!requirement) throw new Error("请先填写需求说明");

  const alias = input.customerGroupId != null ? null : customerAliasOf(input.customerName ?? "");
  let context = await kbContext(requirement, {
    userId: input.userId,
    customerGroupId: input.customerGroupId ?? null,
    customerAlias: alias,
  });
  // 该客户知识库为空时回落全团队：新客户第一次报价也应能参考同类项目历史。
  if (!context.citations.length && alias) {
    context = await kbContext(requirement, { userId: input.userId });
  }

  if (!context.citations.length) {
    return {
      source: "empty",
      proposal: {
        title: "",
        summary: "知识库还没有可参考的历史报价。可以先用「需求估算」按价目表拆工作量，等报价成交后再沉淀入知识库。",
        items: [],
        assumptions: [],
        questions: [],
        historicalPatterns: [],
      },
      citations: [],
      degraded: "empty",
      latencyMs: Date.now() - started,
    };
  }

  const proposal = await chatJson(
    [
      {
        role: "system",
        content: [
          "你是 FDE 报价起草助手。依据「知识库历史资料」和客户需求生成报价草稿建议（只建议，不定价）。",
          "历史资料已脱敏（客户是别名、金额只有区间）；引用历史时用 [编号] 标注来源，不要编造资料里没有的数字。",
          "结构化建议：items 用给定 roleId（人力角色）；days 只填建议人天（可小数）；未明确的填 0 并写入 questions。",
          "kind 只有 custom（定制）/training（培训）/outsourcing（驻场）/hardware（硬件代采）四类。",
          "输出前自检：不得出现成本、毛利、红线、内部、利润、底价、审批阈值、人天单价字样。",
          "返回 JSON：{title,summary,items:[{kind,name,note,roleId,days,headcount,months,evidence:[需求原文]}],assumptions,questions,historicalPatterns}",
        ].join("\n"),
      },
      {
        role: "user",
        content: JSON.stringify({
          requirement,
          catalogRoles: input.catalogRoles.slice(0, 30),
          historicalContext: context.contextText,
        }),
      },
    ],
    DraftProposalSchema,
    { temperature: 0.2, maxTokens: 8_192, signal: input.signal, operationTimeoutMs: input.operationTimeoutMs ?? 120_000 }
  );

  const items = proposal.items.map(item => ({
    ...item,
    note: scrubAiText(item.note),
    suggestedDays: item.kind === "custom" || item.kind === "training" ? item.days : null,
  }));
  return {
    source: "kb",
    proposal: {
      title: scrubAiText(proposal.title),
      summary: scrubAiText(proposal.summary),
      items,
      assumptions: proposal.assumptions.map(scrubAiText),
      questions: proposal.questions.map(scrubAiText),
      historicalPatterns: proposal.historicalPatterns.map(scrubAiText),
    },
    citations: context.citations,
    degraded: context.degraded,
    latencyMs: Date.now() - started,
  };
}

// ───────────────────────────────────────────────────────────────────
// 2. AI 审查：报价红线与异常检查（服务端规则 + AI 归纳，均不落库）
// ───────────────────────────────────────────────────────────────────

export type KbReviewFinding = {
  severity: "blocker" | "warning" | "info";
  area: "redline" | "amount" | "completeness" | "contract";
  message: string;
};

export type KbReviewResult = {
  source: "rule+ai" | "rule";
  findings: KbReviewFinding[];
  summary: string;
  citations: KbCitation[];
  degraded?: "ai" | "embedding" | "rerank" | "empty";
  latencyMs: number;
};

/** 规则检查（确定性，不依赖 AI）：审批门、金额档异常、缺失必填项、合同红线条款。 */
export function reviewQuoteRules(input: {
  quote: {
    title: string;
    customerName: string;
    status: string;
    totalCents: number;
    presentationJson: { contactName?: string; contactPhone?: string; contactEmail?: string; paymentTerms?: string; deliveryScope?: string; validUntil?: string } | null;
  };
  breakdown: QuoteBreakdown | null;
  approvalGate: { requiresApproval: boolean; costUnknown: boolean; belowMarginFloor: boolean; reasons: string[]; approved: boolean; canExport: boolean };
  contract?: { status: string; clauses: Record<string, string> } | null;
}): KbReviewFinding[] {
  const findings: KbReviewFinding[] = [];
  const gate = input.approvalGate;

  // 红线与审批门（口径同 quoteService.approvalGate，只提示不裁决）
  if (gate.reasons.includes("below_redline")) {
    findings.push({ severity: "blocker", area: "redline", message: "毛利跌破红线：此价直接对外承诺会被一票否决，先调整范围或价格，或走审批。" });
  } else if (gate.reasons.includes("low_margin")) {
    findings.push({ severity: "warning", area: "redline", message: "毛利未达标：建议复核价格构成，或准备审批理由再提交。" });
  }
  if (gate.reasons.includes("discount")) {
    findings.push({ severity: "warning", area: "redline", message: "折扣超过审批线：需要管理员审批后才能发送对客。" });
  }
  if (gate.costUnknown) {
    findings.push({ severity: "warning", area: "completeness", message: "部分角色的价目表费率不完整：红线判断不可靠，请管理员先补全。" });
  }
  if (!gate.approved && gate.requiresApproval && input.quote.status === "sent") {
    findings.push({ severity: "blocker", area: "redline", message: "报价已发送但尚未通过审批：请回撤或补审批，避免无审批对外承诺。" });
  }

  // 金额档异常
  if (input.quote.totalCents > 0 && input.breakdown) {
    const lines = input.breakdown.lines.filter(line => !line.informational);
    if (!lines.length) {
      findings.push({ severity: "warning", area: "amount", message: "报价明细为空但总额非零：请检查计价配置。" });
    }
    const unpriced = lines.filter(line => line.amountCents === 0 && line.category !== "tax");
    if (unpriced.length) {
      findings.push({ severity: "info", area: "amount", message: `有 ${unpriced.length} 行金额为 0（如硬件待补金额），确认是否故意保留。` });
    }
  } else if (input.quote.status !== "draft" && input.quote.totalCents === 0) {
    findings.push({ severity: "warning", area: "amount", message: `报价已进入 ${input.quote.status} 状态但总额为 0：请核对计价。` });
  }

  // 必填项（对客呈现层）
  const presentation = input.quote.presentationJson;
  if (presentation) {
    if (!presentation.paymentTerms?.trim()) findings.push({ severity: "warning", area: "completeness", message: "对客付款条件未填写：建议在发送前补充。" });
    if (!presentation.deliveryScope?.trim()) findings.push({ severity: "info", area: "completeness", message: "交付范围未填写：合同派生时会退化为默认背景描述。" });
    if (!presentation.validUntil?.trim()) findings.push({ severity: "info", area: "completeness", message: "报价有效期未填写：默认无截止，建议注明。" });
    if (!presentation.contactName?.trim() && !presentation.contactEmail?.trim()) {
      findings.push({ severity: "warning", area: "completeness", message: "客户联系人姓名与邮箱均为空：确认单/合同无法定向发送。" });
    }
  } else if (input.quote.status !== "draft") {
    findings.push({ severity: "warning", area: "completeness", message: "对客呈现层完全未配置：发送前建议至少补付款条件与联系人。" });
  }

  // 合同红线条款（只查关键字面：空/占位符，与合同 AI 审查同口径但不重复其结论）
  if (input.contract) {
    if (input.contract.status === "signed") {
      findings.push({ severity: "info", area: "contract", message: "合同已签署：签署证据以线下为准，报价侧不可再改金额。" });
    } else {
      for (const [key, body] of Object.entries(input.contract.clauses)) {
        if (typeof body === "string" && (/________|待补充|TODO/i.test(body) || body.trim().length < 20)) {
          findings.push({ severity: "warning", area: "contract", message: `合同「${key}」条款过短或含占位符：签署前必须补齐。` });
        }
      }
    }
  }

  return findings;
}

/** AI 审查主入口：规则（确定性）+ AI 归纳（可降级为纯规则），引用知识库同价位/同客户历史。 */
export async function reviewQuoteWithKb(input: {
  quoteId: number;
  userId: number;
  signal?: AbortSignal;
  operationTimeoutMs?: number;
  /** 供规则检查的报价快照（服务端装配，前端不可传）。 */
  snapshot: Parameters<typeof reviewQuoteRules>[0];
}): Promise<KbReviewResult> {
  const started = Date.now();
  const findings = reviewQuoteRules(input.snapshot);
  const band = amountBandOf(input.snapshot.quote.totalCents);

  const context = await kbContext(`${input.snapshot.quote.title} ${input.snapshot.quote.status} ${band.label} 审查 异常`, {
    userId: input.userId,
    excludeQuoteId: input.quoteId,
  });

  let summary: string;
  let source: KbReviewResult["source"] = "rule";
  let degraded: KbReviewResult["degraded"] = context.degraded;

  if (findings.length || context.citations.length) {
    try {
      const ruleDigest = findings.map(finding => `[${finding.severity}] ${finding.area}: ${finding.message}`).join("\n");
      const answer = await chatText(
        [
          {
            role: "system",
            content: [
              "你是 FDE 报价审查助手。已有确定性规则检查结论与知识库历史资料，把两者归纳成一段可读的审查总结。",
              "要求：中文短句，先总体结论（能否发送/是否需审批），再列最关键 2–4 条问题；引用历史时用 [编号] 标注。",
              "不得推翻规则检查的结论，不得编造资料里没有的数字或客户名，不得出现成本/毛利/红线/内部/利润/底价字样。",
            ].join("\n"),
          },
          {
            role: "user",
            content: `报价状态：${input.snapshot.quote.status}，金额档 ${band.label}。\n规则检查结论：\n${ruleDigest || "无问题"}\n\n知识库历史资料：\n${context.contextText || "无"}`,
          },
        ],
        { temperature: 0.2, maxTokens: 600, signal: input.signal, operationTimeoutMs: input.operationTimeoutMs ?? 60_000 }
      );
      summary = scrubAiText(String(answer ?? "").trim());
      source = "rule+ai";
    } catch (error) {
      if (error instanceof LlmError) {
        degraded = degraded ?? "ai";
        summary = findings.length
          ? `规则检查发现 ${findings.filter(item => item.severity === "blocker").length} 处阻断、${findings.filter(item => item.severity === "warning").length} 处警告。AI 归纳暂不可用，以上为规则结论。`
          : "规则检查未发现问题。AI 归纳暂不可用，以上为规则结论。";
      } else throw error;
    }
  } else {
    summary = "规则检查与知识库检索均未发现问题，可以按流程推进。";
  }

  // findings 全部来自确定性规则（AI 只做归纳总结，不新增发现，避免编造）。
  return {
    source,
    findings,
    summary,
    citations: context.citations,
    ...(degraded ? { degraded } : {}),
    latencyMs: Date.now() - started,
  };
}

// ───────────────────────────────────────────────────────────────────
// 3. AI 试算：确定性计价 + AI 汇总说明（结构化输出，供人工复核）
// ───────────────────────────────────────────────────────────────────

export type KbEstimateResult = {
  /** 计价全部由服务端确定性公式给出（computeBuilderQuote），AI 不算钱。 */
  computation: {
    lines: Array<{ name: string; kindLabel: string; effortDays: number; revenue: number; taxCategory: string; tax: number }>;
    netRevenue: number;
    totalTax: number;
    grandTotal: number;
    marginPct: number | null;
    belowFloor: boolean;
    taxBreakdown: Array<{ category: string; ratePct: number; revenueCents: number; taxCents: number }>;
    amountBandLabel: string;
  };
  narrative: string | null;
  degraded?: "ai" | "embedding" | "rerank" | "empty";
  citations: KbCitation[];
  latencyMs: number;
};

export async function estimateWithKb(input: {
  items: BuilderItem[];
  roles: Array<{ id: string; name: string; costPerDay: number; pricePerDay: number }>;
  discountPct: number;
  taxConfig: Parameters<typeof computeBuilderQuote>[3];
  userId: number;
  signal?: AbortSignal;
  operationTimeoutMs?: number;
}): Promise<KbEstimateResult> {
  const started = Date.now();
  // 1) 确定性计价：金额/税/毛利全部来自现有公式（与 Builder 实时预览同一实现）。
  const summary = computeBuilderQuote(input.items, input.roles as never, input.discountPct, input.taxConfig);
  const computation: KbEstimateResult["computation"] = {
    lines: summary.lines.map(line => ({
      name: line.item.name,
      kindLabel: line.kindLabel,
      effortDays: line.effortDays,
      revenue: line.revenue,
      taxCategory: line.taxCategory,
      tax: line.tax,
    })),
    netRevenue: summary.netRevenue,
    totalTax: summary.totalTax,
    grandTotal: summary.grandTotal,
    marginPct: summary.marginPct,
    belowFloor: summary.belowFloor,
    taxBreakdown: summary.taxBreakdown.map(entry => ({ category: entry.category, ratePct: entry.ratePct, revenueCents: entry.revenueCents, taxCents: entry.taxCents })),
    amountBandLabel: amountBandOf(Math.round(summary.grandTotal * 100)).label,
  };

  // 2) 知识库上下文（同价位历史）：供 AI 汇总时对照。
  const band = amountBandOf(Math.round(summary.grandTotal * 100));
  const context = await kbContext(`报价 试算 ${band.label} ${input.items.map(item => item.name).join(" ")}`, {
    userId: input.userId,
  });

  // 3) AI 汇总：只描述结构与历史对照，不重算金额。
  let narrative: string | null = null;
  let degraded: KbEstimateResult["degraded"] = context.degraded;
  try {
    const answer = await chatText(
      [
        {
          role: "system",
          content: [
            "你是 FDE 报价试算助手。服务端已给出确定性计价结果（金额、税目、金额档），你只做可读的汇总说明。",
            "要求：中文短句，先给含税总价与金额档，再说明税目构成与折扣口径；可与知识库历史对照（用 [编号] 引用），但不得改动任何数字。",
            "不得出现成本、毛利、红线、内部、利润、底价、审批阈值、人天单价字样；不得编造历史数字。",
          ].join("\n"),
        },
        {
          role: "user",
          content: `计价结果：\n${JSON.stringify({
            未税收入: computation.netRevenue,
            税额: computation.totalTax,
            含税总价: computation.grandTotal,
            金额档: computation.amountBandLabel,
            税目构成: computation.taxBreakdown.map(entry => `${entry.category} ${entry.ratePct}%`),
            行数: computation.lines.length,
          })}\n\n知识库历史资料：\n${context.contextText || "无"}`,
        },
      ],
      { temperature: 0.2, maxTokens: 600, signal: input.signal, operationTimeoutMs: input.operationTimeoutMs ?? 60_000 }
    );
    narrative = scrubAiText(String(answer ?? "").trim());
  } catch (error) {
    if (error instanceof LlmError) {
      degraded = degraded ?? "ai";
    } else throw error;
  }

  return {
    computation,
    narrative,
    citations: context.citations,
    ...(degraded ? { degraded } : {}),
    latencyMs: Date.now() - started,
  };
}

// 保留导出以便测试引用内部术语清单口径。
export { INTERNAL_TERMS };
