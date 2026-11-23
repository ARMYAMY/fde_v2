import { requireAgentFallbackChoice, AgentFallbackChoiceRequired } from "./agentFallbackChoice";
import { z } from "zod";
import { chatText, type LlmOperationOptions, LlmError } from "../lib/llm";
import { env } from "../lib/env";
import { resolveContractQuoteInvocation } from "./openjiuwenRoutes";
import { auditAcceptedReply, auditRejectedReply } from "./openjiuwenAudit";
import { quoteReference } from "./auditContext";
import {
  auditOpenJiuwenFallback,
  callOpenJiuwenAgent,
  OpenJiuwenError,
} from "../integrations/openjiuwen";

export const AdviceNarrativeInputSchema = z.object({
  revenueCents: z.number().int(),
  costCents: z.number().int(),
  surchargeCents: z.number().int(),
  rebateCents: z.number().int(),
  marginPct: z.number(),
  software: z.object({ revenueCents: z.number().int(), costCents: z.number().int(), floorPct: z.number() }),
  hardware: z.object({ revenueCents: z.number().int(), costCents: z.number().int(), floorPct: z.number() }).nullable(),
  floorCents: z.number().int(),
  roomCents: z.number().int(),
  /** 来源报价：仅用于审计上下文，不参与计算。 */
  quoteId: z.number().int().positive().optional(),
});
export type AdviceNarrativeInput = z.infer<typeof AdviceNarrativeInputSchema>;

export const AdviceNarrativeResultSchema = z.object({
  sentences: z.array(z.string().trim().min(1).max(160)).min(1).max(5),
  source: z.enum(["ai", "ai-agent", "rule"]),
  /** 中台 agent 调用的工具溯源（仅 source=ai-agent 时非空；名称 + 耗时）。 */
  agentTools: z.array(z.object({
    name: z.string().min(1).max(120),
    argumentsBrief: z.string().max(200).default(""),
  })).max(8).default([]),
  /** 中台 agent 单次调用总耗时（毫秒），用于前端提示。 */
  agentLatencyMs: z.number().int().min(0).nullable().default(null),
});
export type AdviceNarrativeResult = z.infer<typeof AdviceNarrativeResultSchema>;

/** 工具 arguments → 一句话简述（截断，避免把完整 JSON 挤进 UI）。 */
function toolArgumentsBrief(argumentsRaw: string): string {
  try {
    const parsed = JSON.parse(argumentsRaw) as Record<string, unknown>;
    const entries = Object.entries(parsed)
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .slice(0, 3)
      .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value).slice(0, 60) : String(value).slice(0, 60)}`);
    return entries.join(" · ").slice(0, 200);
  } catch {
    return argumentsRaw.slice(0, 200);
  }
}

/** 数字 → 万元字符串（给模型读，够短且不丢量级）。 */
const wan = (cents: number) => `${(cents / 100 / 10000).toFixed(2)}万`;

/**
 * 模型输出 → 3-5 句短句：先按行、再按句号切分，去掉编号/项目符号，
 * 过滤空行与超长段（超长段再按标点切一次），避免整段话被丢弃后降级。
 */
function splitSentences(raw: string): string[] {
  const cleaned = raw
    .replace(/^\s*(```\w*\s*|\{.*|\[.*)/gm, "")
    .split(/\n+/)
    .map(line => line.replace(/^[\s\d.、,，)）(（\-*#>]+/, "").trim())
    .filter(Boolean)
    .flatMap(line => (line.length > 120 ? line.split(/[。！？!?]/).map(part => part.trim()) : [line]));
  return cleaned
    .map(sentence => sentence.replace(/[。！？!?]+$/, "").trim())
    .filter(sentence => sentence.length > 4 && sentence.length <= 160)
    .slice(0, 5);
}

/** 规则模板：由真实数字拼确定性句子（降级路径，绝不编造）。 */
function ruleNarrative(input: AdviceNarrativeInput): string[] {
  const sentences: string[] = [];
  const pct = (value: number) => value.toFixed(1);
  if (input.roomCents >= 0) {
    sentences.push(`当前毛利率 ${pct(input.marginPct)}%，在软件 ${pct(input.software.floorPct)}%${input.hardware ? ` / 硬件 ${pct(input.hardware.floorPct)}%` : ""}红线之上，这个价能报。`);
    sentences.push(`议价空间 ${wan(input.roomCents)} 元，占未税报价 ${pct(input.revenueCents > 0 ? input.roomCents / input.revenueCents * 100 : 0)}%，让价低于底价就要走审批。`);
  } else {
    sentences.push(`当前报价距底价还差 ${wan(-input.roomCents)} 元，按此价签会跌破毛利红线，需要调整范围、成本或报价。`);
  }
  sentences.push(`下一步：核对差旅、云资源、第三方费用与后续维护是否已计入 ${wan(input.costCents)} 元成本。`);
  return sentences;
}

// 轻量内存缓存：同一数字包 5 分钟内不重复调用（数字变 → key 变）
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; result: AdviceNarrativeResult }>();
const MAX_CACHE = 64;

function cacheKey(input: AdviceNarrativeInput): string {
  return JSON.stringify([input.revenueCents, input.costCents, input.surchargeCents, input.rebateCents, Math.round(input.marginPct * 100), input.software, input.hardware, input.floorCents, input.roomCents]);
}

/**
 * 中台 agent 通道（一期试点）：把核算数字发给 openJiuwen 上的「FDE报价专家」，
 * 取 summary_response 短句。数字以 fde_v2 计算为准，agent 只做解释与建议。
 * 配置/网络/鉴权任一失败返回 null（调用方降级商汤直连，再降规则模板）。
 */
async function adviceFromOpenJiuwen(parsed: AdviceNarrativeInput, signal?: AbortSignal, operationTimeoutMs?: number, actor?: { id: number; username: string }): Promise<AdviceNarrativeResult | null> {
  if (!env.featureOpenjiuwenAgent) return null;
  try {
    const invocation = resolveContractQuoteInvocation("quoteAdvice");
    const config = invocation?.config;
    if (!config) return null;
    const query =
      `这是一张报价单的核算数字（金额为唯一事实，禁止改动或编造）：` +
      `未税报价 ${wan(parsed.revenueCents)} 元；已录入成本 ${wan(parsed.costCents)} 元；` +
      `附加税 ${wan(parsed.surchargeCents)} 元；退税红利 ${wan(parsed.rebateCents)} 元；` +
      `当前毛利率 ${parsed.marginPct.toFixed(1)}%；软件红线 ${parsed.software.floorPct}%` +
      (parsed.hardware ? `；硬件红线 ${parsed.hardware.floorPct}%` : "") +
      `；未税底价 ${wan(parsed.floorCents)} 元；议价空间 ${wan(parsed.roomCents)} 元。` +
      `数字已由系统核算，本任务仅解释给定数据，无需检索历史报价或调用核算工具，不输出思考过程。` +
      `请输出 3-5 句中文短句（每句不超过 60 字、每行一句、不要编号或标题）：这单为什么能报这个价、风险点在哪、下一步做什么。`;
    const auditContext = {
      userId: actor?.id ?? null, username: actor?.username ?? null,
      originLabel: "报价建议 · 这单怎么报更稳妥", ...quoteReference(parsed.quoteId), shortCode: config.shortCode,
    };
    const reply = await callOpenJiuwenAgent(config, query, {
      signal, operationTimeoutMs, targetKind: invocation?.target.kind,
      channel: "advice_narrative",
      context: auditContext,
      query,
      deferAudit: true,
    });
    const sentences = splitSentences(reply.text);
    if (!sentences.length) {
      auditRejectedReply(reply, "advice_narrative", auditContext, "未返回可展示的建议句子");
      return null;
    }
    const narrative = AdviceNarrativeResultSchema.safeParse({
      sentences, source: "ai-agent",
      agentTools: reply.toolCalls.map(call => ({ name: call.name, argumentsBrief: toolArgumentsBrief(call.arguments) })),
      agentLatencyMs: reply.latencyMs,
    });
    if (!narrative.success) {
      auditRejectedReply(reply, "advice_narrative", auditContext, "建议结果未通过结构校验");
      return null;
    }
    auditAcceptedReply(reply, "advice_narrative", auditContext);
    return narrative.data;
  } catch (error) {
    if (signal?.aborted || (error instanceof OpenJiuwenError && error.kind === "agent" && signal?.aborted)) throw error;
    if (signal?.aborted) throw error;
    // 配置缺失/鉴权失败/网络错误/超时：静默降级，不透出给用户（审计落库）
    auditOpenJiuwenFallback(error, "advice_narrative", {
      shortCode: resolveContractQuoteInvocation("quoteAdvice")?.config.shortCode ?? "",
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      originLabel: "报价建议 · 这单怎么报更稳妥",
      ...quoteReference(parsed.quoteId),
    });
    requireAgentFallbackChoice(error);
    console.warn(JSON.stringify({
      event: "oj_agent_fallback",
      kind: error instanceof OpenJiuwenError ? error.kind : "unknown",
      message: (error as Error)?.message?.slice(0, 120) ?? String(error).slice(0, 120),
    }));
    return null;
  }
}

export async function adviceNarrative(input: AdviceNarrativeInput, opts: LlmOperationOptions = {}): Promise<AdviceNarrativeResult> {
  const parsed = AdviceNarrativeInputSchema.parse(input);
  const key = cacheKey(parsed);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  const rule: AdviceNarrativeResult = { sentences: ruleNarrative(parsed), source: "rule", agentTools: [], agentLatencyMs: null };
  const deadline = Date.now() + (opts.operationTimeoutMs ?? 30_000);
  const remaining = () => Math.max(0, deadline - Date.now());

  // 一级：中台 agent（openJiuwen FDE报价专家）——开关开启且配置齐全时优先
  try {
    const agentResult = await adviceFromOpenJiuwen(parsed, opts.signal, remaining() * 0.7, opts.actor);
    if (agentResult) {
      if (cache.size >= MAX_CACHE) cache.clear();
      cache.set(key, { at: Date.now(), result: agentResult });
      return agentResult;
    }
  } catch (error) {
    if (opts.signal?.aborted || error instanceof AgentFallbackChoiceRequired) throw error;
  }

  try {
    const raw = await chatText([
      {
        role: "system",
        content: "你是 FDE 团队的报价助手。用户给出一张报价单的核算数字（未税收入、成本、附加税、退税红利、毛利、红线底价、议价空间）。" +
          "数字是唯一事实，禁止改动、编造或引入数字之外的信息。输出 3-5 句中文短句，结论先行：这单为什么能报这个价、风险点在哪、下一步做什么。每句不超过 60 字。只输出句子，每行一句，不要编号、标题或 JSON。",
      },
      {
        role: "user",
        content: JSON.stringify({
          未税报价: `${wan(parsed.revenueCents)} 元`, 已录入成本: `${wan(parsed.costCents)} 元`,
          附加税: `${wan(parsed.surchargeCents)} 元`, 退税红利: `${wan(parsed.rebateCents)} 元`,
          当前毛利率: `${parsed.marginPct.toFixed(1)}%`,
          软件红线: `${parsed.software.floorPct}%`, ...(parsed.hardware ? { 硬件红线: `${parsed.hardware.floorPct}%` } : {}),
          未税底价: `${wan(parsed.floorCents)} 元`, 议价空间: `${wan(parsed.roomCents)} 元`,
        }),
      },
    ], { temperature: 0.4, maxTokens: 400, ...opts, operationTimeoutMs: remaining() });
    const sentences = splitSentences(raw);
    const result: AdviceNarrativeResult = sentences.length
      ? AdviceNarrativeResultSchema.parse({ sentences, source: "ai", agentTools: [], agentLatencyMs: null })
      : rule;
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(key, { at: Date.now(), result });
    return result;
  } catch (error) {
    // 取消/超时/失败：降级规则模板，但取消不当作成功
    if (opts.signal?.aborted || (error instanceof LlmError && error.kind === "network" && error.resourceCode === "cancelled")) throw error;
    return rule;
  }
}
