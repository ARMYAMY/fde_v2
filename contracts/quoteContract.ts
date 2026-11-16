/**
 * 报价 → 合同初稿（Quote Contract）契约。
 *
 * 目标：把已谈妥的报价一键变成可对外使用的合同初稿。
 * 红线：本契约只承载对客信息（双方信息、范围、价款、法务条款、签署栏），
 * 不得出现成本、毛利、红线、内部参数、审批阈值等非对客字段。
 * 金额全部派生自报价版本 breakdown（唯一事实源），合同不参与计价。
 */
import { z } from "zod";

/** 合同状态：草稿 → 已定稿 → 已签署；任一状态可作废（作废后不可再变更）。 */
export const ContractStatusSchema = z.enum(["draft", "finalized", "signed", "void"]);
export type ContractStatus = z.infer<typeof ContractStatusSchema>;

export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  draft: "草稿",
  finalized: "已定稿",
  signed: "已签署",
  void: "已作废",
};

/** 允许的状态流转（状态机守卫）。 */
export const CONTRACT_STATUS_TRANSITIONS: Record<ContractStatus, ContractStatus[]> = {
  draft: ["finalized", "void"],
  finalized: ["signed", "draft", "void"],
  signed: [],
  void: [],
};

/** 合同明细行：由报价明细（对客口径）投影而来。 */
export const ContractLineSchema = z.object({
  key: z.string().min(1).max(160),
  label: z.string().min(1).max(320),
  /** 对客数量/工作量口径（如「1 套交付模块」「3 人天」）。 */
  workload: z.string().min(1).max(80),
  /** 金额（元，展示文本）。 */
  amountText: z.string().min(1).max(40),
  /** 对客计价说明。 */
  explanation: z.string().min(1).max(500),
});
export type ContractLine = z.infer<typeof ContractLineSchema>;

/** 价款汇总：全部为展示文本，由后端从 breakdown.totals 派生。 */
export const ContractAmountsSchema = z.object({
  subtotalText: z.string().min(1),
  discountText: z.string().min(1),
  taxText: z.string().min(1),
  totalText: z.string().min(1),
  totalChinese: z.string().min(1),
  currency: z.literal("CNY"),
});
export type ContractAmounts = z.infer<typeof ContractAmountsSchema>;

/** 法务基础条款（可在 quote_settings 集中维护）。 */
export const ContractTemplateSchema = z.object({
  /** 付款方式与节点。 */
  paymentTerms: z.string().trim().min(1).max(4000),
  /** 交付与验收方式。 */
  deliveryAcceptance: z.string().trim().min(1).max(4000),
  /** 知识产权归属。 */
  intellectualProperty: z.string().trim().min(1).max(4000),
  /** 保密条款。 */
  confidentiality: z.string().trim().min(1).max(4000),
  /** 质保与售后。 */
  warranty: z.string().trim().min(1).max(4000),
  /** 违约责任。 */
  liability: z.string().trim().min(1).max(4000),
  /** 争议解决。 */
  disputeResolution: z.string().trim().min(1).max(4000),
});
export type ContractTemplate = z.infer<typeof ContractTemplateSchema>;

/** 合同正文（可编辑快照）：创建时从模板与报价派生，保存后独立演进。 */
export const ContractContentSchema = z.object({
  /** 项目背景（对客口径，默认取报价标题与交付范围）。 */
  background: z.string().trim().min(1).max(2000),
  template: ContractTemplateSchema,
});
export type ContractContent = z.infer<typeof ContractContentSchema>;

/** 甲乙双方信息（对客）。 */
export const ContractPartySchema = z.object({
  name: z.string().min(1).max(200),
  contactName: z.string().max(80).nullable(),
  contactPhone: z.string().max(40).nullable(),
  contactEmail: z.string().max(120).nullable(),
});
export type ContractParty = z.infer<typeof ContractPartySchema>;

/** 合同单条列表行。 */
export const ContractListItemSchema = z.object({
  id: z.number().int().positive(),
  contractNo: z.string().min(1),
  quoteId: z.number().int().positive(),
  quoteNo: z.string().min(1),
  title: z.string().min(1),
  customerName: z.string().min(1),
  status: ContractStatusSchema,
  statusLabel: z.string().min(1),
  totalText: z.string().min(1),
  ownerName: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ContractListItem = z.infer<typeof ContractListItemSchema>;

/** 完整合同文档（对客口径聚合）。 */
export const QuoteContractDocumentSchema = z.object({
  id: z.number().int().positive(),
  contractNo: z.string().min(1),
  quoteId: z.number().int().positive(),
  quoteNo: z.string().min(1),
  revisionNo: z.number().int().min(0),
  title: z.string().min(1),
  customerName: z.string().min(1),
  status: ContractStatusSchema,
  statusLabel: z.string().min(1),
  statusNote: z.string().max(500).nullable(),
  ownerName: z.string().min(1),
  issuedOn: z.string().min(1),
  validUntil: z.string().nullable(),
  customer: ContractPartySchema,
  vendor: ContractPartySchema,
  /** 报价类型口径（产品 / 项目型交付）。 */
  modeLabel: z.string().min(1),
  priceModeLabel: z.string().min(1),
  lines: z.array(ContractLineSchema).max(80),
  amounts: ContractAmountsSchema,
  /** 交付范围（对客）。 */
  deliveryText: z.string().min(1),
  content: ContractContentSchema,
  /** 是否可以编辑正文（负责人或管理员、且未签署未作废）。 */
  editable: z.boolean(),
  updatedAt: z.string().min(1),
});
export type QuoteContractDocument = z.infer<typeof QuoteContractDocumentSchema>;

export const CreateContractFromQuoteInputSchema = z.object({
  quoteId: z.number().int().positive(),
});
export type CreateContractFromQuoteInput = z.infer<typeof CreateContractFromQuoteInputSchema>;

export const GetContractInputSchema = z.object({
  contractId: z.number().int().positive(),
});

export const UpdateContractDraftInputSchema = z.object({
  contractId: z.number().int().positive(),
  content: ContractContentSchema,
});
export type UpdateContractDraftInput = z.infer<typeof UpdateContractDraftInputSchema>;

export const ChangeContractStatusInputSchema = z.object({
  contractId: z.number().int().positive(),
  status: ContractStatusSchema,
  note: z.string().trim().max(500).optional(),
});
export type ChangeContractStatusInput = z.infer<typeof ChangeContractStatusInputSchema>;

export const ListContractsInputSchema = z.object({
  cursor: z.union([z.number().int().positive(), z.string().min(1).max(256)]).optional(),
  limit: z.number().int().min(1).max(100).default(30),
  status: ContractStatusSchema.optional(),
  search: z.string().trim().max(100).optional(),
});
export type ListContractsInput = z.infer<typeof ListContractsInputSchema>;

export const ListContractsResultSchema = z.object({
  items: z.array(ContractListItemSchema),
  nextCursor: z.number().int().positive().nullable(),
});
export type ListContractsResult = z.infer<typeof ListContractsResultSchema>;

export const CreateContractResultSchema = z.object({
  contractId: z.number().int().positive(),
  contractNo: z.string().min(1),
});
export type CreateContractResult = z.infer<typeof CreateContractResultSchema>;

export const ContractPlainTextResultSchema = z.object({
  text: z.string().min(1),
});
