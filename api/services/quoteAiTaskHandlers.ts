import { TRPCError } from "@trpc/server";
import { generateOptimizePlans } from "@contracts/builder";
import { z } from "zod";
import type { QuoteAiTaskKind } from "@contracts/quoteAiTask";
import { QuoteRequirementInputSchema } from "@contracts/estimateRequirement";
import { BuilderOptimizeInputSchema, CopilotParseInputSchema, optimizeQuoteWithAi, parseCopilotInstruction } from "./quoteBuilderAiService";
import { AdviceNarrativeInputSchema, adviceNarrative } from "./quoteAdviceNarrativeService";
import { QuoteRewriteInputSchema, rewriteQuoteText } from "./quoteRewriteService";
import { CONTRACT_ANNOTATION_TIMEOUT_MS, ContractAiReviewInputSchema, reviewContractClauses, preliminaryContractReview } from "./quoteContractAiService";
import { QuoteRecognizeInputSchema, recognizeRequirement } from "./quoteRecognizeService";
import { parseQuoteRequirement } from "./quoteRequirementService";
import { QuoteDraftInputSchema, draftQuote } from "./quoteDraftService";
import { ensureDefaultPriceBook } from "./quoteService";
import { gatherDraftMemory } from "./quoteMemoryService";
import { getSqliteClient } from "../queries/connection";
import { getQuoteContract } from "./quoteContractService";
import { assertContractReadable, assertContractContribution } from "./quoteAccess";
import { contractReviewAuthor, withReviewAuthor } from "@contracts/quoteContractReview";
import { saveContractAiReview, updateContractAiReviewSuggestion } from "./quoteContractReviewStore";

const schemas = { optimize: BuilderOptimizeInputSchema, copilot: CopilotParseInputSchema, advice: AdviceNarrativeInputSchema,
  rewrite: QuoteRewriteInputSchema, contractReview: ContractAiReviewInputSchema.extend({ editToken: z.string().min(1).max(128), revisionNo: z.number().int().nonnegative() }),
  recognize: QuoteRecognizeInputSchema, parseRequirement: QuoteRequirementInputSchema, draft: QuoteDraftInputSchema };
export function validateQuoteAiTask(kind: QuoteAiTaskKind, input: unknown): unknown {
  const parsed = schemas[kind].safeParse(input);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "AI 任务输入不完整或超出限制，请检查内容后重试" });
  return parsed.data;
}
export function quoteAiTaskActor(userId: number) {
  const user = getSqliteClient().prepare("SELECT id,username,role,status,must_change_password AS mustChange,real_name AS realName,display_name AS displayName FROM users WHERE id=?").get(userId) as { id: number; username: string; role: string; status: string; mustChange: number; realName: string | null; displayName: string | null } | undefined;
  if (!user || user.status !== "approved" || user.mustChange) throw new TRPCError({ code: "FORBIDDEN", message: "账号状态已变化，请重新登录后再试" });
  return user;
}

export async function assertQuoteAiTaskReadable(kind: QuoteAiTaskKind, input: unknown, userId: number) {
  if (kind !== "contractReview") return;
  await assertContractReadable(quoteAiTaskActor(userId), ContractAiReviewInputSchema.parse(input).contractId);
}

async function reviewedDocument(input: unknown, user: ReturnType<typeof quoteAiTaskActor>) {
  const parsed = schemas.contractReview.parse(input);
  await assertContractContribution(user, parsed.contractId);
  const doc = await getQuoteContract(user, parsed.contractId);
  if (doc.editToken !== parsed.editToken || doc.revisionNo !== parsed.revisionNo) throw new TRPCError({ code: "CONFLICT", message: "合同版本已变化，请基于最新版本重新审查" });
  if (parsed.focus && !doc.editable) throw new TRPCError({ code: "FORBIDDEN", message: "当前合同正文不可编辑" });
  return { parsed, doc };
}
/** Deterministic results do not wait behind queued model work. */
export async function prepareQuoteAiTaskSnapshot(kind: QuoteAiTaskKind, input: unknown, userId: number) {
  if (kind === "optimize") {
    const parsed = BuilderOptimizeInputSchema.parse(input);
    return { result: { plans: generateOptimizePlans(parsed.items, parsed.roles, parsed.discountPct, parsed.taxConfig), note: "" }, stage: "方案已计算，AI 建议等待生成" };
  }
  if (kind === "contractReview") {
    const actor = quoteAiTaskActor(userId);
    const { parsed, doc } = await reviewedDocument(input, actor);
    // 单条批注重生成不需要整份规则快照，避免先把旧的四节结果推回前端。
    if (parsed.focus) return null;
    return { result: withReviewAuthor(preliminaryContractReview(doc), contractReviewAuthor(actor)), stage: "规则检查已完成，AI 条款审查等待执行" };
  }
  return null;
}
export async function executeQuoteAiTask(kind: QuoteAiTaskKind, input: unknown, userId: number, signal: AbortSignal) {
  const user = quoteAiTaskActor(userId);
  const budgets: Record<QuoteAiTaskKind, number> = { optimize: 35_000, copilot: 30_000, advice: 30_000, rewrite: 20_000, contractReview: 90_000, recognize: 90_000, parseRequirement: 45_000, draft: 90_000 };
  const opts = { signal, operationTimeoutMs: budgets[kind], actor: { id: user.id, username: user.username } };
  switch (kind) {
    case "optimize": return optimizeQuoteWithAi(BuilderOptimizeInputSchema.parse(input), opts);
    case "copilot": return parseCopilotInstruction(CopilotParseInputSchema.parse(input), opts);
    case "advice": return adviceNarrative(AdviceNarrativeInputSchema.parse(input), opts);
    case "rewrite": return rewriteQuoteText(QuoteRewriteInputSchema.parse(input), opts);
    case "recognize": return recognizeRequirement(QuoteRecognizeInputSchema.parse(input), opts);
    case "parseRequirement": return parseQuoteRequirement(QuoteRequirementInputSchema.parse(input), opts);
    case "contractReview": {
      const { parsed, doc } = await reviewedDocument(input, user);
      const result = await reviewContractClauses(user, parsed, { ...opts, document: doc, operationTimeoutMs: parsed.focus ? CONTRACT_ANNOTATION_TIMEOUT_MS : opts.operationTimeoutMs });
      await assertContractContribution(quoteAiTaskActor(userId), parsed.contractId);
      try {
        if (parsed.focus) {
          const suggestion = result.source !== "rule" ? result.sections.annotations[0]?.suggestion : "";
          if (suggestion) updateContractAiReviewSuggestion({ contractId: parsed.contractId, userId: user.id, focus: parsed.focus, suggestion });
        } else {
          saveContractAiReview({
            contractId: parsed.contractId, actor: user,
            revisionNo: parsed.revisionNo, editToken: parsed.editToken, result,
          });
        }
      } catch (error) {
        // 审查已经完成，落库失败不能把用户结果丢掉；下次重新审查会覆盖。
        console.warn("contract_ai_review_save_failed", error instanceof Error ? error.name : "unknown");
      }
      return result;
    }
    case "draft": {
      const parsed = QuoteDraftInputSchema.parse(input);
      const book = await ensureDefaultPriceBook(userId);
      const memory = await gatherDraftMemory({ customerName: parsed.customerName, actor: { id: user.id, role: user.role } });
      return { ...await draftQuote(parsed.requirement, book, parsed.mode, memory, opts), usedMemory: memory.length };
    }
  }
}
