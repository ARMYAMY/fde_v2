import { issuableScopes } from "@contracts/agentScopes";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { StartQuoteAiTaskSchema } from "@contracts/quoteAiTask";
import { startQuoteAiTask, getQuoteAiTask, latestQuoteAiTask, cancelQuoteAiTask, listQuoteEstimateStatuses, decideQuoteAgentFallback } from "../services/quoteEstimateJobs";
import { startQuoteEstimate, getQuoteEstimate, cancelQuoteEstimate } from "../services/quoteEstimateJobs";
import { PriceBookRulesSchema, QuoteConfigSchema, QuoteListStatusFilterSchema, QuotePresentationSchema, QuotePricingError, QuoteStatusSchema } from "@contracts/quote";
import { adminQuery, createRouter, protectedQuery } from "../middleware";
import { LLM_CONFIG } from "../lib/llm";
import { resolveAiConfig } from "../services/aiServiceConfig";
import { draftQuote, QuoteDraftInputSchema } from "../services/quoteDraftService";
import { QuoteRewriteInputSchema, rewriteQuoteText } from "../services/quoteRewriteService";
import { QuoteRecognizeInputSchema, recognizeRequirement } from "../services/quoteRecognizeService";
import { gatherDraftMemory } from "../services/quoteMemoryService";
import { issueAgentToken, listAgentTokens, revokeAgentToken, clearRevokedAgentTokens } from "../services/quoteAgentService";
import { QuoteRequirementInputSchema, EstimateRequirementResultSchema } from "@contracts/estimateRequirement";
import { parseQuoteRequirement } from "../services/quoteRequirementService";
import { BuilderOptimizeInputSchema, CopilotParseInputSchema, optimizeQuoteWithAi, parseCopilotInstruction } from "../services/quoteBuilderAiService";
import { AdviceNarrativeInputSchema, adviceNarrative } from "../services/quoteAdviceNarrativeService";
import { BuilderEstimateInputSchema, BuilderEstimateResultSchema } from "@contracts/quoteBuilderEstimate";
import { estimateBuilderWithAi } from "../services/quoteBuilderEstimateService";
import { addRetroSample, applyCalibration as applyRetroCalibration, confirmRetroSample, getCalibratedBoost, listCalibrationProfiles, listRetroSamples, QuoteRetroAddInputSchema, removeRetroSample } from "../services/quoteRetroService";
import { activatePriceBook, changeQuoteStatus, countDeletedQuotes, createQuote, deleteQuote, duplicateQuote, ensureDefaultPriceBook, getQuoteDetail, listPriceBooks, listQuoteCustomerOptions, listQuotes, restoreQuote, updateQuoteMeta, updateQuotePresentation, previewQuote, recordQuoteExport, reviseQuote, savePriceBook } from "../services/quoteService";
import { listQuotesByCustomerGroup } from "../services/customerLink";
import { assertQuoteReadable } from "../services/quoteAccess";
import { loadPermissionGrants } from "../services/permissionGrants";
import { mayDecideQuoteApproval, quoteApprovalSettings, readQuoteApprovalAssignment, updateQuoteApprovalSettings } from "../services/quoteApprovalWorkflow";
import { resolveContractQuoteInvocation } from "../services/openjiuwenRoutes";
import { getCompanyProfile, writeCompanyProfilePatch } from "../services/companyProfile";
import { reviewQuoteRules } from "../services/openjiuwenKbActions";
import { buildQuoteReviewSnapshot } from "../services/quoteReviewSnapshot";
import { redactInternalMetricsFor } from "../services/quoteInternalMetrics";

const QuoteIdSchema = z.object({ quoteId: z.number().int().positive() });
const CustomerRef = z.number().int().positive().nullable().optional();
const RequestId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_:-]+$/).optional();
const ExpectedRevision = z.number().int().min(0);
const QuoteCreateInput = z.object({
  title: z.string().trim().min(1, "请填写报价标题").max(200),
  customerName: z.string().trim().min(1, "请填写客户名称").max(200),
  customerGroupId: CustomerRef,
  projectId: CustomerRef,
  config: QuoteConfigSchema,
  priceBookId: z.number().int().positive().optional(),
  changeNote: z.string().trim().max(500).optional(),
  requestId: RequestId,
});
const QuoteReviseInput = z.object({
  quoteId: z.number().int().positive(),
  expectedRevisionNo: ExpectedRevision,
  config: QuoteConfigSchema,
  priceBookId: z.number().int().positive().optional(),
  changeNote: z.string().trim().max(500).optional(),
  requestId: RequestId,
});
function pricing<T>(run: () => T): T {
  try { return run(); }
  catch (error) {
    if (error instanceof QuotePricingError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
    throw error;
  }
}

export const quoteRouter = createRouter({
  decideAgentFallback: protectedQuery.input(z.object({ requestId: z.string().min(1).max(128), accept: z.boolean() }))
    .mutation(({ input, ctx }) => decideQuoteAgentFallback(ctx.user.id, input.requestId, input.accept)),
  aiTasks: createRouter({
    start: protectedQuery.input(StartQuoteAiTaskSchema).mutation(({ input, ctx }) => startQuoteAiTask(ctx.user.id, input.requestId, input.kind, input.scope, input.input)),
    get: protectedQuery.input(z.object({ requestId: z.string().min(1).max(128) })).query(({ input, ctx }) => getQuoteAiTask(ctx.user.id, input.requestId)),
    latest: protectedQuery.input(z.object({ scope: z.string().min(1).max(240) })).query(({ input, ctx }) => latestQuoteAiTask(ctx.user.id, input.scope)),
    cancel: protectedQuery.input(z.object({ requestId: z.string().min(1).max(128) })).mutation(({ input, ctx }) => cancelQuoteAiTask(ctx.user.id, input.requestId)),
  }),
  estimateJobs: createRouter({
    start: protectedQuery.input(BuilderEstimateInputSchema.extend({ requestId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/) })).mutation(async ({ input, ctx }) => {
      await ensureDefaultPriceBook(ctx.user.id);
      return startQuoteEstimate(ctx.user.id, input.requestId, { requirement: input.requirement, priceBookId: input.priceBookId, provisional: input.provisional, clarificationAnswers: input.clarificationAnswers });
    }),
    get: protectedQuery.input(z.object({ requestId: z.string().min(1).max(128) })).query(({ input, ctx }) => getQuoteEstimate(ctx.user.id, input.requestId)),
    statuses: protectedQuery
      .input(z.object({ requestIds: z.array(z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/)).max(10) }))
      .query(({ input, ctx }) => listQuoteEstimateStatuses(ctx.user.id, input.requestIds)),
    cancel: protectedQuery.input(z.object({ requestId: z.string().min(1).max(128) })).mutation(({ input, ctx }) => cancelQuoteEstimate(ctx.user.id, input.requestId)),
  }),
  catalogs: createRouter({
    list: protectedQuery.query(async ({ ctx }) => { await ensureDefaultPriceBook(ctx.user.id); return listPriceBooks(); }),
    active: protectedQuery.query(({ ctx }) => ensureDefaultPriceBook(ctx.user.id)),
    save: adminQuery.input(z.object({ name: z.string().trim().max(120).optional(), note: z.string().trim().max(500).optional(), rules: PriceBookRulesSchema })).mutation(({ input, ctx }) => savePriceBook(ctx.user, input)),
    activate: adminQuery.input(z.object({ priceBookId: z.number().int().positive() })).mutation(({ input, ctx }) => activatePriceBook(ctx.user, input.priceBookId)),
  }),

  /** 只有管理员维护并查看已关联报价版本的复盘样本与学习系数。 */
  retro: createRouter({
    list: adminQuery.query(async () => {
      const [samples, boost, profiles] = await Promise.all([listRetroSamples(), getCalibratedBoost(), listCalibrationProfiles()]);
      return { samples, calibratedBoost: boost, profiles };
    }),
    add: adminQuery.input(QuoteRetroAddInputSchema).mutation(({ input, ctx }) => addRetroSample(ctx.user.id, input)),
    remove: adminQuery.input(z.object({ id: z.number().int().positive() })).mutation(({ input, ctx }) => removeRetroSample(ctx.user.id, input.id)),
    confirm: adminQuery.input(z.object({ id: z.number().int().positive() })).mutation(({ input, ctx }) => confirmRetroSample(ctx.user.id, input.id)),
    calibrate: adminQuery.mutation(({ ctx }) => applyRetroCalibration(ctx.user.id)),
  }),

  /** PAT 明文只返回一次，列表与撤销只作用于当前账号。 */
  agentTokens: createRouter({
    list: protectedQuery.query(({ ctx }) => listAgentTokens(ctx.user.id)),
    create: protectedQuery.input(z.object({
      name: z.string().trim().min(1, "请填写令牌用途").max(60),
      scopes: z.array(z.enum(issuableScopes)).min(1).max(issuableScopes.length).optional(),
    }).strict()).mutation(({ ctx, input }) => issueAgentToken(ctx.user.id, input.name, input.scopes)),
    revoke: protectedQuery.input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => ({ revoked: revokeAgentToken(ctx.user.id, input.id) })),
    /** 只清理当前账号下 status=已撤销（revoked_at 非空）的记录，生效中令牌不受影响。 */
    clearRevoked: protectedQuery.mutation(({ ctx }) => ({ deleted: clearRevokedAgentTokens(ctx.user.id) })),
  }),

  customerOptions: protectedQuery.query(() => listQuoteCustomerOptions()),

  /** 客户维度报价列表：该客户（公司）主档下全部报价与状态。 */
  listByCustomer: protectedQuery
    .input(z.object({ customerGroupId: z.number().int().positive(), limit: z.number().int().min(1).max(200).default(100).optional() }))
    .query(({ input, ctx }) => listQuotesByCustomerGroup(ctx.user, input.customerGroupId, input.limit ?? 100)),

  /** 系统级公司（乙方）单一事实来源：所有登录用户可读，管理员可改。 */
  companyProfile: createRouter({
    get: protectedQuery.query(() => getCompanyProfile()),
    update: adminQuery.input(z.object({
      fullName: z.string().trim().max(200).nullable().optional(),
      website: z.string().trim().max(200).nullable().optional(),
      defaultOwnerPhone: z.string().trim().max(40).nullable().optional(),
      defaultOwnerEmail: z.string().trim().max(120).nullable().optional(),
    })).mutation(({ input }) => writeCompanyProfilePatch(input)),
  }),
  parseRequirement: protectedQuery.input(QuoteRequirementInputSchema).output(EstimateRequirementResultSchema).mutation(({ input, ctx }) => parseQuoteRequirement(input, { signal: ctx.req.signal, operationTimeoutMs: 75_000 })),
  recognizeRequirement: protectedQuery.input(QuoteRecognizeInputSchema).mutation(({ input, ctx }) => recognizeRequirement(input, { signal: ctx.req.signal })),
  estimateBuilderWithAi: protectedQuery.input(BuilderEstimateInputSchema).output(BuilderEstimateResultSchema).mutation(async ({ input, ctx }) => {
    await ensureDefaultPriceBook(ctx.user.id);
    // 输出已限制 ≤4000 token（实测约 40s 生成）；120s 预算留足首帧与网络余量，分片静默 60s 仍快速失败。
    return estimateBuilderWithAi(input, { signal: ctx.req.signal, operationTimeoutMs: 120_000, userId: ctx.user.id, actor: ctx.user });
  }),

  updateMeta: protectedQuery.input(z.object({
    quoteId: z.number().int().positive(), title: z.string().trim().min(1, "请填写报价标题").max(200),
    customerName: z.string().trim().min(1, "请填写客户名称").max(200), customerGroupId: CustomerRef,
  })).mutation(({ input, ctx }) => updateQuoteMeta(ctx.user, input)),
  updatePresentation: protectedQuery.input(z.object({ quoteId: z.number().int().positive(), presentation: QuotePresentationSchema })).mutation(({ input, ctx }) => updateQuotePresentation(ctx.user, input)),
  rewriteText: protectedQuery.input(QuoteRewriteInputSchema).mutation(async ({ input, ctx }) => {
    // 只有中台不可用时才强制要求默认模型；中台已接通时不应被 LLM 配置挡住。
    if (!LLM_CONFIG.mock && !resolveContractQuoteInvocation("quotePolish")) {
      try { resolveAiConfig(); }
      catch { throw new TRPCError({ code: "PRECONDITION_FAILED", message: "AI服务尚未配置或暂不可用，请管理员在设置中启用模型" }); }
    }
    return rewriteQuoteText(input, { signal: ctx.req.signal, operationTimeoutMs: 45_000 });
  }),
  draftWithAi: protectedQuery.input(QuoteDraftInputSchema).mutation(async ({ input, ctx }) => {
    if (!LLM_CONFIG.mock && !resolveContractQuoteInvocation("quoteDraft")) {
      try { resolveAiConfig(); }
      catch { throw new TRPCError({ code: "PRECONDITION_FAILED", message: "AI服务尚未配置或暂不可用，请管理员在设置中启用模型，或改用手动报价" }); }
    }
    const book = await ensureDefaultPriceBook(ctx.user.id);
    const memory = await gatherDraftMemory({ customerName: input.customerName, actor: ctx.user });
    const result = await draftQuote(input.requirement, book, input.mode, memory, { signal: ctx.req.signal, operationTimeoutMs: 75_000 });
    return { ...result, usedMemory: memory.length };
  }),

  // 报价预览改 POST：修订对话框把整张报价配置发来重算（历史 URL 查询串最长约 22KB，
  // 触发 Apache LimitRequestLine 8190 → 414），数据走请求体后不再受请求行长限制。
  // 语义与原 query 完全一致：同样经 protectedQuery 鉴权与 Zod 校验，仅传输方式变化。
  preview: protectedQuery.input(z.object({ config: QuoteConfigSchema, priceBookId: z.number().int().positive().optional() })).mutation(async ({ input, ctx }) => {
    await ensureDefaultPriceBook(ctx.user.id);
    return pricing(() => previewQuote(input));
  }),
  create: protectedQuery.input(QuoteCreateInput).mutation(async ({ input, ctx }) => {
    await ensureDefaultPriceBook(ctx.user.id);
    return pricing(() => createQuote(ctx.user, input));
  }),
  duplicate: protectedQuery.input(z.object({ quoteId: z.number().int().positive(), title: z.string().trim().max(200).optional(), requestId: RequestId })).mutation(({ input, ctx }) => pricing(() => duplicateQuote(ctx.user, input))),
  revise: protectedQuery.input(QuoteReviseInput).mutation(({ input, ctx }) => pricing(() => reviseQuote(ctx.user, input))),
  changeStatus: protectedQuery.input(z.object({ quoteId: z.number().int().positive(), expectedRevisionNo: ExpectedRevision, status: QuoteStatusSchema, note: z.string().trim().max(500).optional(), returnApproval: z.literal(true).optional() })).mutation(({ input, ctx }) => changeQuoteStatus(ctx.user, input)),
  approvalSettings: adminQuery.query(() => quoteApprovalSettings()),
  updateApprovalSettings: adminQuery.input(z.object({ amountCents: z.number().int().positive().max(1_000_000_000_000).nullable(), approverId: z.number().int().positive().nullable(), version: z.number().int().nonnegative() }))
    .mutation(({ input, ctx }) => updateQuoteApprovalSettings(input, ctx.user.id)),
  recordExport: protectedQuery.input(z.object({ quoteId: z.number().int().positive(), revisionNo: z.number().int().min(0).optional(), note: z.string().trim().max(200).optional() })).mutation(({ input, ctx }) => recordQuoteExport(ctx.user, input)),
  list: protectedQuery.input(z.object({
    page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(50).default(20), status: QuoteListStatusFilterSchema.optional(),
    search: z.string().trim().max(100).optional(), mode: z.enum(["product", "project"]).optional(), sort: z.enum(["updated", "amount"]).optional(), myApproval: z.boolean().optional(),
  })).query(({ input, ctx }) => listQuotes(ctx.user, input)),
  // 软删除（回收站）：仅草稿/测算中可删，服务端强校验；恢复把状态还原成删除前的值。
  delete: protectedQuery.input(z.object({ quoteId: z.number().int().positive(), note: z.string().trim().max(200).optional() })).mutation(({ input, ctx }) => deleteQuote(ctx.user, input)),
  restore: protectedQuery.input(QuoteIdSchema).mutation(({ input, ctx }) => restoreQuote(ctx.user, input)),
  // 「已删除」筛选的数量徽标（与列表同一口径，只数当前账号可见的软删除记录）。
  deletedCount: protectedQuery.query(({ ctx }) => countDeletedQuotes(ctx.user)),
  get: protectedQuery.input(QuoteIdSchema).query(async ({ input, ctx }) => {
    // 先按读权限校验：不可读统一 404，避免通过详情/审查推断报价是否存在。
    await assertQuoteReadable(ctx.user, input.quoteId);
    const detail = await getQuoteDetail(input.quoteId);
    const grants = await loadPermissionGrants(ctx.user.id);
    // 内部成本/毛利/红线只对负责人、管理员与审批授权人可见；其余可读用户置空（不改变客户侧金额）。
    const internalVisible = ctx.user.role === "admin" || detail.quote.ownerUserId === ctx.user.id || grants.has("quote:approve") || grants.has("contract:finalize");
    const redacted = internalVisible
      ? detail
      : {
          ...detail,
          currentRevision: detail.currentRevision && redactInternalMetricsFor([detail.currentRevision], false)[0],
          revisions: redactInternalMetricsFor(detail.revisions, false),
        };
    const waiting = detail.quote.status === "pending_approval";
    const assignment = waiting ? readQuoteApprovalAssignment(input.quoteId, detail.quote.currentRevisionNo) : null;
    return {
      ...redacted,
      ruleFindings: reviewQuoteRules(buildQuoteReviewSnapshot(redacted)),
      approvalAssigneeName: assignment?.name ?? null,
      abilities: { canApprove: waiting && mayDecideQuoteApproval(ctx.user.id, detail.quote.ownerUserId, assignment) },
    };
  }),
  optimizeWithAi: protectedQuery.input(BuilderOptimizeInputSchema).mutation(({ input, ctx }) => optimizeQuoteWithAi(input, { signal: ctx.req.signal, operationTimeoutMs: 75_000, actor: { id: ctx.user.id, username: ctx.user.username } })),
  copilotParse: protectedQuery.input(CopilotParseInputSchema).mutation(({ input, ctx }) => parseCopilotInstruction(input, { signal: ctx.req.signal, operationTimeoutMs: 45_000, actor: { id: ctx.user.id, username: ctx.user.username } })),
  // 「这单怎么报价更稳妥」AI 解释：真实数字驱动，超时/失败降级规则模板（后端内存缓存 5 分钟）。
  adviceNarrative: protectedQuery.input(AdviceNarrativeInputSchema).mutation(({ input, ctx }) => adviceNarrative(input, { signal: ctx.req.signal, operationTimeoutMs: 15_000, actor: { id: ctx.user.id, username: ctx.user.username } })),
});
