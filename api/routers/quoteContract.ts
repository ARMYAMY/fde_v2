/**
 * 合同初稿 tRPC 路由：生成、读取、列表、编辑正文、状态流转、复制文本、模板维护。
 * 鉴权沿用既有约定：读用 protectedQuery，改模板用 adminQuery。
 */
import { assertContractContribution } from "../services/quoteAccess";
import { z } from "zod";
import {
  ChangeContractStatusInputSchema,
  ContractClausesSchema,
  CreateContractFromQuoteInputSchema,
  CreateContractResultSchema,
  GetContractInputSchema,
  ListContractsInputSchema,
  ListContractsResultSchema,
  QuoteContractDocumentSchema,
  UpdateContractDraftInputSchema,
} from "@contracts/quoteContract";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { ContractAiReviewFeedSchema } from "@contracts/quoteContractReview";
import { buildContractPlainText } from "../services/quoteContractCopy";
import {
  changeContractStatus,
  createContractFromQuote,
  getQuoteContract,
  listContracts,
  regenerateFromQuote,
  saveContractDraft,
} from "../services/quoteContractService";
import {
  loadCompanyProfile,
  loadContractTemplate,
  saveCompanyProfile,
  saveContractTemplate,
} from "../services/quoteContractTemplate";
import {
  ContractAiReviewInputSchema,
  ContractAiReviewResultSchema,
  reviewContractClauses,
} from "../services/quoteContractAiService";
import { loadContractAiReviewFeed, saveContractAiReview, updateContractAiReviewSuggestion } from "../services/quoteContractReviewStore";

export const quoteContractRouter = createRouter({
  /** 报价详情页入口：从选定报价生成合同初稿。 */
  createFromQuote: protectedQuery
    .input(CreateContractFromQuoteInputSchema)
    .output(CreateContractResultSchema)
    .mutation(({ input, ctx }) => createContractFromQuote(ctx.user, input)),

  get: protectedQuery
    .input(GetContractInputSchema)
    .output(QuoteContractDocumentSchema)
    .query(({ input, ctx }) => getQuoteContract(ctx.user, input.contractId)),

  /** AI 条款审查（中台 agent 试点；失败自动降级规则清单）。 */
  aiReview: protectedQuery
    .input(ContractAiReviewInputSchema)
    .output(ContractAiReviewResultSchema)
    .mutation(async ({ input, ctx }) => {
      await assertContractContribution(ctx.user, input.contractId);
      // 先固定本次审查对应的合同版本，避免审查期间正文被保存后把旧结果标成新版本。
      const doc = await getQuoteContract(ctx.user, input.contractId);
      const result = await reviewContractClauses(ctx.user, input, { document: doc });
      await assertContractContribution(ctx.user, input.contractId);
      try {
        if (input.focus) {
          const suggestion = result.source !== "rule" ? result.sections.annotations[0]?.suggestion : "";
          if (suggestion) updateContractAiReviewSuggestion({ contractId: input.contractId, userId: ctx.user.id, focus: input.focus, suggestion });
        } else {
          saveContractAiReview({ contractId: input.contractId, actor: ctx.user, revisionNo: doc.revisionNo, editToken: doc.editToken, result });
        }
      } catch (error) {
        console.warn("contract_ai_review_save_failed", error instanceof Error ? error.name : "unknown");
      }
      return result;
    }),

  /** 合同页共享批注：所有用户最新审查结果的合并视图。 */
  reviewFeed: protectedQuery
    .input(GetContractInputSchema)
    .output(ContractAiReviewFeedSchema)
    .query(({ input, ctx }) => loadContractAiReviewFeed(ctx.user, input.contractId)),

  list: protectedQuery
    .input(ListContractsInputSchema)
    .output(ListContractsResultSchema)
    .query(({ input, ctx }) => listContracts(ctx.user, input)),

  saveDraft: protectedQuery
    .input(UpdateContractDraftInputSchema)
    .mutation(({ input, ctx }) => saveContractDraft(ctx.user, input)),

  changeStatus: protectedQuery
    .input(ChangeContractStatusInputSchema)
    .mutation(({ input, ctx }) => changeContractStatus(ctx.user, input)),

  /** 从同一报价重新生成新版本（新记录）。 */
  regenerate: protectedQuery
    .input(CreateContractFromQuoteInputSchema)
    .output(CreateContractResultSchema)
    .mutation(({ input, ctx }) => regenerateFromQuote(ctx.user, input)),

  copyText: protectedQuery
    .input(GetContractInputSchema)
    .query(async ({ input, ctx }) => {
      const doc = await getQuoteContract(ctx.user, input.contractId, true);
      return { text: buildContractPlainText(doc) };
    }),

  /** 当前生效的条款模板与公司抬头（含收款账户，仅管理员）。 */
  template: adminQuery.query(() => ({
    template: loadContractTemplate(),
    company: loadCompanyProfile(),
  })),

  /** 保存条款模板（管理员）。 */
  saveTemplate: adminQuery
    .input(z.object({ template: ContractClausesSchema }))
    .mutation(({ input, ctx }) => ({ template: saveContractTemplate(ctx.user, input.template) })),

  /** 保存公司抬头与收款账户（管理员）；报价单/确认单/合同同源生效。 */
  saveCompany: adminQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(200),
        contactName: z.string().trim().max(80).nullable().optional(),
        contactPhone: z.string().trim().max(40).nullable().optional(),
        contactEmail: z.string().trim().max(120).nullable().optional(),
        address: z.string().trim().max(200).nullable().optional(),
        taxNo: z.string().trim().max(40).nullable().optional(),
        bankName: z.string().trim().max(120).nullable().optional(),
        bankAccount: z.string().trim().max(40).nullable().optional(),
        bankCode: z.string().trim().max(40).nullable().optional(),
      }),
    )
    .mutation(({ input, ctx }) => ({
      company: saveCompanyProfile(ctx.user, {
        name: input.name,
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        contactEmail: input.contactEmail,
        address: input.address,
        taxNo: input.taxNo,
        bankName: input.bankName,
        bankAccount: input.bankAccount,
        bankCode: input.bankCode,
      }),
    })),
});
