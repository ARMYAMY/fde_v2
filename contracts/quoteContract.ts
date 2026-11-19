/**
 * 报价 → 合同（Quote Contract）契约。
 *
 * 目标：把已谈妥的报价一键变成可对外签署的《服务销售合同》：
 * 主合同（11 章） + 附件一 采购订单 + 附件二 验收报告。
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
  /** 对客计价说明；手工新增项可能没有备注，允许为空，但不能阻断整份合同装载。 */
  explanation: z.string().max(500),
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

/** 第二章服务期限条款默认文本：起止日期留空，由用户在合同正文里手动填写（不用日期控件）。 */
export const DEFAULT_SERVICE_TERM_CLAUSE = "1. 服务期限：本合同项下服务期限为 ________ 起至 ________ 止。";

/**
 * 主合同法务条款（v2，与《服务销售合同》11 章一一对应，可在 quote_settings 集中维护）。
 * 第 2 章「服务期限及相关信息」中，服务期限条款与双方联系人正文一起可编辑。
 */
export const ContractClausesSchema = z.object({
  /** 第一章：采购及服务内容（采购订单机制、交付方式）。 */
  purchaseService: z.string().trim().min(1).max(8000),
  /** 第二章：服务期限（起止日期直接在正文手填，格式不限）。 */
  serviceTerm: z.string().trim().min(1).max(4000).default(DEFAULT_SERVICE_TERM_CLAUSE),
  /** 第三章：价款及支付（电汇、发票税率、付款节点、收款账户）。 */
  payment: z.string().trim().min(1).max(8000),
  /** 第四章：服务验收与异议。 */
  acceptance: z.string().trim().min(1).max(8000),
  /** 第五章：所有权和知识产权。 */
  intellectualProperty: z.string().trim().min(1).max(8000),
  /** 第六章：保密及合规要求。 */
  confidentialityCompliance: z.string().trim().min(1).max(8000),
  /** 第七章：违约责任。 */
  liability: z.string().trim().min(1).max(8000),
  /** 第八章：免责条款。 */
  forceMajeure: z.string().trim().min(1).max(8000),
  /** 第九章：争议解决方式。 */
  disputeResolution: z.string().trim().min(1).max(8000),
  /** 第十章：合同的生效和变更。 */
  effectiveness: z.string().trim().min(1).max(8000),
  /** 第十一章：其他约定（案例宣传、责任上限、关联公司、欠款终止、份数、签订地）。 */
  otherTerms: z.string().trim().min(1).max(8000),
});
export type ContractClauses = z.infer<typeof ContractClausesSchema>;

/** 主合同可变业务信息：发票税率、签订地、份数、甲方联系人与地址。 */
export const ContractMetaSchema = z.object({
  /** @deprecated 服务期限已改为 clauses.serviceTerm 正文手填；此字段仅用于旧草稿迁移，不再出现在页面。 */
  serviceStart: z.string().trim().max(40).default(""),
  /** @deprecated 同上。 */
  serviceEnd: z.string().trim().max(40).default(""),
  invoiceTaxRate: z.string().trim().max(80).default(""),
  signingPlace: z.string().trim().max(80).default(""),
  copies: z.string().trim().max(20).default(""),
  /** 甲方联系人（姓名 · 电话 · 邮箱，合同签署页同口径）。 */
  customerContactText: z.string().trim().max(200).default(""),
  /** 甲方联系地址。 */
  customerAddress: z.string().trim().max(200).default(""),
});
export type ContractMeta = z.infer<typeof ContractMetaSchema>;

export const ContractAcceptanceInputSchema = z.object({
  /** 验收结果：默认保留「合格 / 不合格（需说明）」待填。 */
  resultText: z.string().trim().max(2000),
  remark: z.string().trim().max(2000),
});
export type ContractAcceptanceInput = z.infer<typeof ContractAcceptanceInputSchema>;

/** 合同正文（可编辑快照）：创建时从模板与报价派生，保存后独立演进。 */
export const ContractContentSchema = z.object({
  /** 项目背景（对客口径，默认取报价标题与交付范围）。 */
  background: z.string().trim().min(1).max(2000),
  clauses: ContractClausesSchema,
  meta: ContractMetaSchema,
  acceptance: ContractAcceptanceInputSchema,
});
export type ContractContent = z.infer<typeof ContractContentSchema>;

/** 旧版（技术开发与服务合同）7 条法务条款：只读兼容，不再写入。 */
export const LegacyContractTemplateSchema = z.object({
  paymentTerms: z.string().trim().min(1).max(4000),
  deliveryAcceptance: z.string().trim().min(1).max(4000),
  intellectualProperty: z.string().trim().min(1).max(4000),
  confidentiality: z.string().trim().min(1).max(4000),
  warranty: z.string().trim().min(1).max(4000),
  liability: z.string().trim().min(1).max(4000),
  disputeResolution: z.string().trim().min(1).max(4000),
});
export type LegacyContractTemplate = z.infer<typeof LegacyContractTemplateSchema>;

export const LegacyContractContentSchema = z.object({
  background: z.string().trim().min(1).max(2000),
  template: LegacyContractTemplateSchema,
});
export type LegacyContractContent = z.infer<typeof LegacyContractContentSchema>;

/** 甲乙双方信息（对客）。 */
export const ContractPartySchema = z.object({
  name: z.string().min(1).max(200),
  contactName: z.string().max(80).nullable(),
  contactPhone: z.string().max(40).nullable(),
  contactEmail: z.string().max(120).nullable(),
  /** 联系地址（可空）。 */
  address: z.string().max(200).nullable().optional(),
  /** 乙方开票/收款信息（甲方可空）。 */
  taxNo: z.string().max(40).nullable().optional(),
  bankName: z.string().max(120).nullable().optional(),
  bankAccount: z.string().max(40).nullable().optional(),
  bankCode: z.string().max(40).nullable().optional(),
});
export type ContractParty = z.infer<typeof ContractPartySchema>;

/** 采购订单行（附件一）：年度订阅/运维/增值 与 定制化人天 共用一个结构，靠 group 区分。 */
export const PurchaseOrderLineSchema = z.object({
  key: z.string().min(1).max(160),
  /** annual（年度订阅类，含产品运维/增值服务） | custom（定制化服务，按人天）。 */
  group: z.enum(["annual", "custom"]),
  /** 产品类型：硬件产品 / 云与 Token / 软件与差旅 / 产品运维 / 增值服务 / 定制化服务。 */
  productType: z.string().min(1).max(40),
  /** 服务的名称和描述。 */
  label: z.string().min(1).max(320),
  /** 数量（展示文本，保留原始数量口径）。 */
  quantityText: z.string().min(1).max(40),
  /** 单位（台/套/月/年/人天…）。 */
  unitText: z.string().min(1).max(20),
  /** 单价（未税，展示文本）。 */
  unitPriceText: z.string().min(1).max(40),
  /** 总价（未税，展示文本）。 */
  totalText: z.string().min(1).max(40),
  /** 行税率（展示文本，如「6%」「13%」「免税 0%」）。 */
  taxRateText: z.string().min(1).max(40),
  /** 备注（交付物说明，空串表示无）。 */
  remark: z.string().max(400),
});
export type PurchaseOrderLine = z.infer<typeof PurchaseOrderLineSchema>;

/** 两段式合计：每年总价与年合计同口径（单年合同）；税率多档时以文案汇总。 */
export const PurchaseOrderTotalsSchema = z.object({
  taxRateText: z.string().min(1).max(80),
  excludingTaxText: z.string().min(1),
  taxText: z.string().min(1),
  includingTaxText: z.string().min(1),
});
export type PurchaseOrderTotals = z.infer<typeof PurchaseOrderTotalsSchema>;

/** 附件一采购订单（派生视图，不落库）。 */
export const PurchaseOrderSchema = z.object({
  annualLines: z.array(PurchaseOrderLineSchema).max(120),
  customLines: z.array(PurchaseOrderLineSchema).max(120),
  annualTotals: PurchaseOrderTotalsSchema,
  customTotals: PurchaseOrderTotalsSchema,
  /** 「交付地点及信息」：默认按双方指定联系人邮箱交付。 */
  deliveryText: z.string().min(1).max(500),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

/** 附件二验收报告（派生 + 可编辑验收结论）。 */
export const AcceptanceReportSchema = z.object({
  contractName: z.string().min(1).max(320),
  contractNo: z.string().min(1).max(80),
  serviceProduct: z.string().min(1).max(320),
  serviceContent: z.string().min(1).max(4000),
  resultText: z.string().max(2000),
  remark: z.string().max(2000),
});
export type AcceptanceReport = z.infer<typeof AcceptanceReportSchema>;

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
  /** 附件一采购订单（年度订阅两段表 + 定制化人天表）。 */
  purchaseOrder: PurchaseOrderSchema,
  /** 附件二验收报告。 */
  acceptance: AcceptanceReportSchema,
  content: ContractContentSchema,
  /** 是否可以编辑正文（负责人或管理员、且未签署未作废）。 */
  editable: z.boolean(),
  /** 当前账号可执行的合同状态动作（服务端计算，前端仅用于隐藏按钮）。 */
  abilities: z.object({ canFinalize: z.boolean(), canSign: z.boolean(), canManage: z.boolean().optional() }).optional(),
  editToken: z.string().default(""),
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
  editToken: z.string().regex(/^[a-f0-9]{64}$/),
  content: ContractContentSchema,
});
export type UpdateContractDraftInput = z.infer<typeof UpdateContractDraftInputSchema>;

export const ChangeContractStatusInputSchema = z.object({
  contractId: z.number().int().positive(),
  editToken: z.string().regex(/^[a-f0-9]{64}$/),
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
