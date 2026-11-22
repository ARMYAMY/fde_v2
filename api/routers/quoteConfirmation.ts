/**
 * 客户确认单 tRPC 路由：读取、编辑事项、复制文本、发送邮件与 SMTP 配置。
 * 鉴权沿用既有约定：读用 protectedQuery，改配置用 adminQuery。
 */
import { z } from "zod";
import {
  ConfirmationCopyKindSchema,
  FeishuStatusSchema,
  QuoteConfirmationIdSchema,
  SaveFeishuSettingsInputSchema,
  SendConfirmationInputSchema,
  SendConfirmationResultSchema,
  SendFeishuInputSchema,
  SaveSmtpSettingsInputSchema,
  SmtpSettingsStatusSchema,
  SmtpTestResultSchema,
  UpdateConfirmationItemsInputSchema,
} from "@contracts/quoteConfirmation";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { buildCopyText, defaultMailSubject } from "../services/quoteConfirmationCopy";
import {
  clearSmtpPassword,
  resolveSmtp,
  saveSmtpSettings,
  sendQuoteConfirmation,
  smtpStatus,
  testSmtpConnection,
} from "../services/quoteConfirmationMail";
import {
  listConfirmationSends,
  loadQuoteConfirmation,
  publishedDocument,
  resetQuoteConfirmationItems,
  saveQuoteConfirmationItems,
} from "../services/quoteConfirmationService";
import { feishuStatus, saveFeishuSettings, sendQuoteConfirmationFeishu } from "../services/quoteConfirmationFeishu";
import { assertQuoteReadable } from "../services/quoteAccess";

export const quoteConfirmationRouter = createRouter({
  get: protectedQuery.input(QuoteConfirmationIdSchema).query(async ({ input, ctx }) => {
    await assertQuoteReadable(ctx.user, input.quoteId);
    const loaded = await loadQuoteConfirmation(input.quoteId);
    return {
      ...publishedDocument(loaded),
      abilities: { canEdit: ctx.user.role === "admin" || loaded.ownerUserId === ctx.user.id },
    };
  }),

  /** 恢复自动生成：删除人工覆盖后重新按报价内容生成。 */
  regenerate: protectedQuery.input(QuoteConfirmationIdSchema).mutation(async ({ input, ctx }) => {
    await resetQuoteConfirmationItems(ctx.user, input.quoteId);
    const loaded = await loadQuoteConfirmation(input.quoteId);
    return publishedDocument(loaded);
  }),

  saveItems: protectedQuery.input(UpdateConfirmationItemsInputSchema).mutation(async ({ input, ctx }) => {
    const result = await saveQuoteConfirmationItems(ctx.user, input);
    return { ...result, document: publishedDocument(await loadQuoteConfirmation(input.quoteId)) };
  }),

  copyText: protectedQuery
    .input(z.object({ quoteId: z.number().int().positive(), kind: ConfirmationCopyKindSchema }))
    .query(async ({ input, ctx }) => {
      await assertQuoteReadable(ctx.user, input.quoteId);
      const loaded = await loadQuoteConfirmation(input.quoteId);
      return { kind: input.kind, text: buildCopyText(publishedDocument(loaded), input.kind) };
    }),

  mailDraft: protectedQuery.input(QuoteConfirmationIdSchema).query(async ({ input, ctx }) => {
    await assertQuoteReadable(ctx.user, input.quoteId);
    const loaded = await loadQuoteConfirmation(input.quoteId);
    const doc = publishedDocument(loaded);
    return {
      subject: defaultMailSubject(doc),
      body: buildCopyText(doc, "email"),
      to: doc.customer.contactEmail ?? "",
      smtp: smtpStatus(),
    };
  }),

  send: protectedQuery
    .input(SendConfirmationInputSchema)
    .output(SendConfirmationResultSchema)
    .mutation(({ input, ctx }) => sendQuoteConfirmation(ctx.user, input)),

  sends: protectedQuery.input(QuoteConfirmationIdSchema).query(async ({ input, ctx }) => {
    await assertQuoteReadable(ctx.user, input.quoteId);
    return listConfirmationSends(input.quoteId);
  }),

  mailStatus: protectedQuery.output(SmtpSettingsStatusSchema).query(() => smtpStatus()),

  saveMailSettings: adminQuery
    .input(SaveSmtpSettingsInputSchema)
    .output(SmtpSettingsStatusSchema)
    .mutation(({ input, ctx }) => saveSmtpSettings(input, ctx.user)),

  clearMailPassword: adminQuery.output(SmtpSettingsStatusSchema).mutation(({ ctx }) => clearSmtpPassword(ctx.user)),

  testMail: adminQuery.output(SmtpTestResultSchema).mutation(() => testSmtpConnection()),

  feishuStatus: protectedQuery.output(FeishuStatusSchema).query(() => feishuStatus()),

  saveFeishuSettings: adminQuery
    .input(SaveFeishuSettingsInputSchema)
    .output(FeishuStatusSchema)
    .mutation(({ input, ctx }) => saveFeishuSettings(input, ctx.user)),

  sendFeishu: protectedQuery
    .input(SendFeishuInputSchema)
    .mutation(({ input, ctx }) => sendQuoteConfirmationFeishu(ctx.user, input)),

  mailSource: protectedQuery.query(() => (resolveSmtp() ? resolveSmtp()?.source ?? "none" : "none")),
});
