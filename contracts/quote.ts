/**
 * 记忆AI 报价：共享类型、价目表规则与确定性计价引擎。
 *
 * 设计依据（见 项目文档/01-总体方案/记忆AI报价系统设计.md）：
 * - 与供应商无关的规则数据驱动计价（参考 open-cpq / supplier-pricing-engine）
 * - 报价误差为零：同一输入 + 同一价目表版本 = 同一结果，引擎内不调用模型
 * - 每一行都解释“价格是怎么来的”，并保留规则来源
 * - 报价修订不可变，价目表版本化，历史报价可复现
 */
import { z } from "zod";
import { BUILDER_UNIT_LABEL, BuilderCatalogCategorySchema, BuilderItemsSchema, BuilderTaxConfigSchema, BuilderUnitSchema, DEFAULT_TAX_CONFIG, MAX_BUILDER_ITEMS, TAX_CATEGORIES, TAX_CATEGORY_META, TaxCategorySchema, builderItemsToProjectConfig, computeBuilderQuote, itemEffortDays, itemQuantity, type BuilderCatalogCategory, type BuilderTaxConfig, type BuilderUnit, type TaxCategory } from "./builder";
import { MoneyRangeError, calculateTaxCents, decimalProduct, decimalSum, percentOfCents, roundDecimalProduct, sumCents, yuanToCents } from "./money";

export const QUOTE_PRICING_VERSION = "quote-pricing-v3";

const Money = z.number().min(0).max(100_000_000);

export const QuoteAddonSelectionSchema = z.object({
  key: z.string().min(1).max(80),
  quantity: z.number().int().min(0).max(100_000),
});

export const ProductQuoteConfigSchema = z.object({
  editionKey: z.string().min(1).max(80),
  seats: z.number().int().min(1).max(10_000),
  storageGb: z.number().int().min(0).max(1_000_000),
  projects: z.number().int().min(0).max(10_000),
  termMonths: z.number().int().min(1).max(60).default(12),
  taxMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  addons: z.array(QuoteAddonSelectionSchema).max(50).default([]),
  manualDiscountPercent: z.number().min(0).max(100).default(0),
});
export type ProductQuoteConfig = z.infer<typeof ProductQuoteConfigSchema>;

export const ProjectLaborLineSchema = z.object({
  roleKey: z.string().min(1).max(80),
  /** 人天，可按半天填报 */
  days: z.number().min(0.5).max(5_000),
  note: z.string().trim().max(200).optional(),
});
export type ProjectLaborLine = z.infer<typeof ProjectLaborLineSchema>;

export const ProjectPhaseSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  lines: z.array(ProjectLaborLineSchema).min(1).max(60),
});
export type ProjectPhase = z.infer<typeof ProjectPhaseSchema>;

export const ProjectExpenseSelectionSchema = z.object({
  key: z.string().min(1).max(80),
  quantity: z.number().int().min(1).max(10_000),
});

// 混合条目的 phase 是展示快照，可保留零人天、精确工作量及完整名称/备注。
const MixedProjectPhaseSchema = ProjectPhaseSchema.extend({
  name: z.string().trim().min(1).max(200),
  lines: z.array(ProjectLaborLineSchema.extend({
    days: z.number().min(0).max(50_000_000),
    note: z.string().trim().max(400).optional(),
  })).max(60),
});

export const ProjectQuoteConfigSchema = z.object({
  mode: z.literal("project"),
  /** 仅为估算来源引用；复盘仍需核验工作量指纹。 */
  estimateId: z.string().trim().min(1).max(128).optional(),
  phases: z.array(MixedProjectPhaseSchema).min(1).max(MAX_BUILDER_ITEMS),
  expenses: z.array(ProjectExpenseSelectionSchema).max(50).default([]),
  taxMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  manualDiscountPercent: z.number().min(0).max(100).default(0),
  mixedItems: BuilderItemsSchema.optional(),
  mixedConfig: BuilderTaxConfigSchema.optional(),
}).superRefine((config, ctx) => {
  if (config.mixedItems !== undefined) {
    if (config.mixedItems.length === 0) ctx.addIssue({ code: "custom", path: ["mixedItems"], message: "请至少添加一个报价条目" });
    if (!config.mixedConfig) ctx.addIssue({ code: "custom", path: ["mixedConfig"], message: "混合报价缺少计价配置快照" });
    if (config.taxMode !== "exclusive") ctx.addIssue({ code: "custom", path: ["taxMode"], message: "混合报价按未税单价另计增值税" });
    if (config.expenses.length) ctx.addIssue({ code: "custom", path: ["expenses"], message: "混合报价费用须保存在条目中" });
  } else {
    if (config.mixedConfig) ctx.addIssue({ code: "custom", path: ["mixedItems"], message: "混合计价配置缺少条目" });
    const legacy = z.array(ProjectPhaseSchema).min(1).max(20).safeParse(config.phases);
    if (!legacy.success) legacy.error.issues.forEach(issue => ctx.addIssue({ ...issue, path: ["phases", ...issue.path] }));
  }
});
export type ProjectQuoteConfig = z.infer<typeof ProjectQuoteConfigSchema>;

/**
 * 兼容历史数据：旧报价没有 mode 字段，按产品报价处理。
 * 新报价由前端显式传入 mode，产品/项目共用同一套修订与审核流程。
 */
/** 报价单的对外呈现与格式定制；不参与计价，可随时调整。 */
export const QuotePresentationSchema = z.object({
  validUntil: z.string().trim().max(30).optional(),
  contactName: z.string().trim().max(80).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  contactEmail: z.string().trim().max(120).optional(),
  ownerPhone: z.string().trim().max(40).optional(),
  ownerEmail: z.string().trim().max(120).optional(),
  paymentTerms: z.string().trim().max(600).optional(),
  deliveryScope: z.string().trim().max(600).optional(),
  notes: z.string().trim().max(600).optional(),
  showLineExplanations: z.boolean().default(false),
});
export type QuotePresentation = z.infer<typeof QuotePresentationSchema>;

export const QuoteConfigSchema = z.preprocess(
  value =>
    value && typeof value === "object" && !("mode" in value)
      ? { ...(value as Record<string, unknown>), mode: "product" }
      : value,
  z.discriminatedUnion("mode", [
    ProductQuoteConfigSchema.extend({ mode: z.literal("product") }),
    ProjectQuoteConfigSchema,
  ])
);
export type QuoteConfig = z.infer<typeof QuoteConfigSchema>;

export const PriceBookEditionSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  /** 版本基础年费（元/年） */
  basePrice: Money,
  includedSeats: z.number().int().min(0).max(10_000),
  includedStorageGb: z.number().int().min(0).max(1_000_000),
  includedProjects: z.number().int().min(0).max(10_000),
  /** 超出入门包后的单价（元/单位/年） */
  seatUnitPrice: Money,
  storageUnitPricePerGb: Money,
  projectUnitPrice: Money,
});

export const PriceBookAddonUnitSchema = z.enum([
  "one_time",
  "per_month",
  "per_year",
  "per_day",
]);
export type PriceBookAddonUnit = z.infer<typeof PriceBookAddonUnitSchema>;

export const PriceBookAddonSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  unit: PriceBookAddonUnitSchema,
  price: Money,
});

export const PriceBookTermSchema = z.object({
  months: z.number().int().min(1).max(60),
  discountPercent: z.number().min(0).max(100),
});

/** 人力单价：对客户的人天单价 + 可选的内部成本单价，用于毛利测算。 */
export const PriceBookLaborRoleSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  dailyRate: Money,
  costDailyRate: Money.optional(),
  /** 展示单位：元/人天（默认）或元/人月；人月按价目表的「人月折算工作日」换算，计价仍走人天。 */
  unit: z.enum(["per_person_day", "per_person_month"]).optional(),
  /** 默认税目：人力与专家默认服务 6%。 */
  taxCategory: TaxCategorySchema.optional(),
});
export type PriceBookLaborRole = z.infer<typeof PriceBookLaborRoleSchema>;

export const PriceBookExpenseUnitSchema = z.enum([
  "one_time",
  "per_day",
  "per_unit",
]);

export const PriceBookExpenseSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  unit: PriceBookExpenseUnitSchema,
  price: Money,
});
export type PriceBookExpense = z.infer<typeof PriceBookExpenseSchema>;

/**
 * 全口径标准价目表条目（四大类中的后三类：硬件一体机 / 云与 Token / 软件 License 与差旅）。
 * 人力与专家组直接复用 laborRoles，避免同一份人天单价存两份。
 */
export const PriceBookCatalogItemSchema = z.object({
  key: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  category: BuilderCatalogCategorySchema,
  /** 计价单位：台/套/月/年包/次；人力类单位在 laborRoles.unit 上。 */
  unit: BuilderUnitSchema,
  /** 对外未税单价（元/单位） */
  listPrice: Money,
  /** 内部成本单价（元/单位）；空值表示成本待补全，不推测成本率 */
  costPrice: Money.optional(),
  /** 默认税目：硬件 hardware_13、云与 Token service_6、自研软件 software_license_13、差旅 service_6。 */
  taxCategory: TaxCategorySchema.default("service_6"),
});
export type PriceBookCatalogItem = z.infer<typeof PriceBookCatalogItemSchema>;
export type PriceBookCatalogUnit = BuilderUnit;
export type PriceBookCatalogCategory = BuilderCatalogCategory;

export const PriceBookProjectSettingsSchema = z
  .object({
    managementPercent: z.number().min(0).max(100).default(0),
    contingencyPercent: z.number().min(0).max(100).default(0),
    /** 软件/服务毛利红线（%）；与 builder 默认 35% 对齐。 */
    marginFloorPercent: z.number().min(0).max(100).default(35),
    /** 硬件代采毛利红线（%）；与 builder 默认 8% 对齐。 */
    hardwareMarginFloorPercent: z.number().min(0).max(100).default(8),
    /** 硬件/算力代采增值税率（%）；与 builder 默认 13% 对齐。 */
    hardwareTaxPercent: z.number().min(0).max(100).default(13),
    /** 自研软件产品对外开票税率（%），默认 13%。 */
    softwareLicenseTaxPercent: z.number().min(0).max(100).default(13),
    /** 软件增值税即征即退后的实际税负（%），默认 3%；退税红利 = 开票税率 − 实际税负。 */
    softwareEffectiveTaxPercent: z.number().min(0).max(100).default(3),
    /** 内部附加税及印花税综合率（%），默认 0.8%。 */
    surchargeAndStampPercent: z.number().min(0).max(100).default(0.8),
    /** 免税技术开发合同仅计的印花税率（%），默认 0.03%。 */
    stampDutyPercent: z.number().min(0).max(100).default(0.03),
    /** 人月折算工作日；与 builder 默认 20 天/月对齐。 */
    daysPerMonth: z.number().min(1).max(31).default(20),
  })
  .superRefine((settings, ctx) => {
    if (settings.softwareEffectiveTaxPercent > settings.softwareLicenseTaxPercent) {
      ctx.addIssue({ code: "custom", path: ["softwareEffectiveTaxPercent"], message: "软件退税后实际税负不能高于对外开票税率" });
    }
    if (settings.stampDutyPercent > settings.surchargeAndStampPercent) {
      ctx.addIssue({ code: "custom", path: ["stampDutyPercent"], message: "免税项印花税率不能高于综合附加税率" });
    }
  });

export const PriceBookRulesSchema = z
  .object({
    currency: z.literal("CNY"),
    editions: z.array(PriceBookEditionSchema).min(1).max(50),
    addons: z.array(PriceBookAddonSchema).max(100).default([]),
    laborRoles: z.array(PriceBookLaborRoleSchema).max(100).default([]),
    /** 全口径价目表：硬件一体机 / 云与 Token / 软件 License 与差旅；只追加，不改历史版本。 */
    catalogItems: z.array(PriceBookCatalogItemSchema).max(200).default([]),
    expenses: z.array(PriceBookExpenseSchema).max(100).default([]),
    projectSettings: PriceBookProjectSettingsSchema.default({
      managementPercent: 0,
      contingencyPercent: 0,
      marginFloorPercent: 35,
      hardwareMarginFloorPercent: 8,
      hardwareTaxPercent: 13,
      softwareLicenseTaxPercent: 13,
      softwareEffectiveTaxPercent: 3,
      surchargeAndStampPercent: 0.8,
      stampDutyPercent: 0.03,
      daysPerMonth: 20,
    }),
    terms: z.array(PriceBookTermSchema).min(1).max(24),
    volumeTiers: z
      .array(
        z.object({
          minSeats: z.number().int().min(1).max(10_000),
          discountPercent: z.number().min(0).max(100),
        })
      )
      .max(50)
      .default([]),
    discountPolicy: z.object({
      maxManualPercent: z.number().min(0).max(100),
      approvalThresholdPercent: z.number().min(0).max(100),
    }),
    tax: z.object({ rate: z.number().min(0).max(1) }),
  })
  .superRefine((rules, ctx) => {
    const editionKeys = new Set<string>();
    rules.editions.forEach((edition, index) => {
      if (editionKeys.has(edition.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["editions", index, "key"],
          message: `版本 key 重复：${edition.key}`,
        });
      }
      editionKeys.add(edition.key);
    });
    const addonKeys = new Set<string>();
    rules.addons.forEach((addon, index) => {
      if (addonKeys.has(addon.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["addons", index, "key"],
          message: `增值服务 key 重复：${addon.key}`,
        });
      }
      addonKeys.add(addon.key);
    });
    if (rules.discountPolicy.approvalThresholdPercent > rules.discountPolicy.maxManualPercent) {
      ctx.addIssue({
        code: "custom",
        path: ["discountPolicy", "approvalThresholdPercent"],
        message: "审批阈值不能高于人工折扣上限",
      });
    }
    const laborKeys = new Set<string>();
    rules.laborRoles.forEach((role, index) => {
      if (laborKeys.has(role.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["laborRoles", index, "key"],
          message: `人力角色 key 重复：${role.key}`,
        });
      }
      laborKeys.add(role.key);
    });
    const expenseKeys = new Set<string>();
    rules.expenses.forEach((expense, index) => {
      if (expenseKeys.has(expense.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["expenses", index, "key"],
          message: `费用项 key 重复：${expense.key}`,
        });
      }
      expenseKeys.add(expense.key);
    });
    const catalogKeys = new Set<string>();
    rules.catalogItems.forEach((item, index) => {
      if (catalogKeys.has(item.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["catalogItems", index, "key"],
          message: `标准价目表条目 key 重复：${item.key}`,
        });
      }
      catalogKeys.add(item.key);
      if (item.costPrice != null && item.costPrice > item.listPrice) {
        ctx.addIssue({
          code: "custom",
          path: ["catalogItems", index, "costPrice"],
          message: `标准价目表条目「${item.name}」的内部成本不能高于对外报价`,
        });
      }
    });
    const tierSeats = new Set<number>();
    rules.volumeTiers.forEach((tier, index) => {
      if (tierSeats.has(tier.minSeats)) {
        ctx.addIssue({
          code: "custom",
          path: ["volumeTiers", index, "minSeats"],
          message: `席位阶梯门槛重复：${tier.minSeats}`,
        });
      }
      tierSeats.add(tier.minSeats);
    });
    const termSet = new Set<number>();
    rules.terms.forEach((term, index) => {
      if (termSet.has(term.months)) {
        ctx.addIssue({
          code: "custom",
          path: ["terms", index, "months"],
          message: `订阅期重复：${term.months} 个月`,
        });
      }
      termSet.add(term.months);
    });
  });
export type PriceBookRules = z.infer<typeof PriceBookRulesSchema>;

export const QuoteLineCategorySchema = z.enum([
  "base",
  "overage",
  "addon",
  "labor",
  "expense",
  "overhead",
  "contingency",
  "term_discount",
  "volume_discount",
  "manual_discount",
  "tax",
]);
export type QuoteLineCategory = z.infer<typeof QuoteLineCategorySchema>;

export const QuoteLineSchema = z.object({
  key: z.string().min(1).max(160),
  label: z.string().min(1).max(320),
  category: QuoteLineCategorySchema,
  quantity: z.number(),
  /** 展示用单价（元），折扣行为负值 */
  unitPrice: z.number(),
  /** 金额（分），折扣行为负值 */
  amountCents: z.number().int(),
  /** 该行不影响合计（例如含税模式下的税额说明） */
  informational: z.boolean().default(false),
  /** 客户可见计价说明；禁止包含采购成本。 */
  explanation: z.string().min(1).max(500),
  /** 内部说明只供内部核算导出使用，不进入客户转换结果。 */
  internalExplanation: z.string().max(500).optional(),
  ruleRef: z.string().min(1).max(200),
  sourceItemId: z.string().min(1).max(80).optional(),
});
export type QuoteLine = z.infer<typeof QuoteLineSchema>;

export const QuoteTotalsSchema = z.object({
  recurringGrossCents: z.number().int(),
  oneTimeGrossCents: z.number().int(),
  subtotalCents: z.number().int(),
  termDiscountCents: z.number().int(),
  volumeDiscountCents: z.number().int(),
  manualDiscountCents: z.number().int(),
  discountCents: z.number().int(),
  taxCents: z.number().int(),
  totalCents: z.number().int(),
  currency: z.literal("CNY"),
});
export type QuoteTotals = z.infer<typeof QuoteTotalsSchema>;

export const QuoteProjectSummarySchema = z.object({
  laborCents: z.number().int(),
  expenseCents: z.number().int(),
  overheadCents: z.number().int(),
  /** 缺少费率时是已知成本的小计，不能当作完整成本。 */
  internalCostCents: z.number().int(),
  missingCostRates: z.boolean().default(false),
  /** 内部附加税及印花税（分）：真实毛利 = 未税收入 − 成本 − 附加税 + 退税红利。 */
  surchargeCents: z.number().int().default(0),
  /** 软件即征即退红利（分）。 */
  rebateCents: z.number().int().default(0),
  marginCents: z.number().int().nullable(),
  marginPercent: z.number().nullable(),
  belowMarginFloor: z.boolean().nullable(),
  /** 软件与服务分流毛利率（%），成本未知时为 null。 */
  softwareMarginPercent: z.number().nullable().optional(),
  /** 硬件代采分流毛利率（%），无硬件条目或成本未知时为 null。 */
  hardwareMarginPercent: z.number().nullable().optional(),
  /** 软件与服务红线（%）。 */
  softwareFloorPercent: z.number().optional(),
  /** 硬件代采红线（%）。 */
  hardwareFloorPercent: z.number().optional(),
  /** 跌破红线的分流标识（software / hardware）。 */
  redlineBreaches: z.array(z.enum(["software", "hardware"])).default([]),
});

export const QuoteBreakdownSchema = z.object({
  pricingVersion: z.enum(["quote-pricing-v1", "quote-pricing-v2", QUOTE_PRICING_VERSION]),
  mode: z.enum(["product", "project"]).default("product"),
  priceBookVersion: z.number().int().min(1),
  config: QuoteConfigSchema,
  lines: z.array(QuoteLineSchema),
  totals: QuoteTotalsSchema,
  projectSummary: QuoteProjectSummarySchema.optional(),
  flags: z.object({
    requiresApproval: z.boolean(),
    costUnknown: z.boolean().default(false),
    approvalThresholdPercent: z.number(),
    maxManualDiscountPercent: z.number(),
    /** 仅因折扣超阈值需要审批；用来在审批理由里区分折扣与红线。 */
    requiresApprovalFromDiscount: z.boolean().default(false),
    /** 毛利红线一票否决：任一软/硬分流跌破对应红线。 */
    belowRedline: z.boolean().default(false),
    redlineBreaches: z.array(z.enum(["software", "hardware"])).default([]),
  }),
  warnings: z.array(z.string()),
});
export type QuoteBreakdown = z.infer<typeof QuoteBreakdownSchema>;

export class QuotePricingError extends Error {
  readonly code:
    | "UNKNOWN_EDITION"
    | "UNKNOWN_ADDON"
    | "DUPLICATE_ADDON"
    | "TERM_NOT_ALLOWED"
    | "DISCOUNT_TOO_HIGH"
    | "EMPTY_SELECTION"
    | "UNKNOWN_LABOR_ROLE"
    | "UNKNOWN_EXPENSE"
    | "MISSING_LABOR_RATES"
    | "AMOUNT_OUT_OF_RANGE"
    | "INVALID_BREAKDOWN";
  constructor(code: QuotePricingError["code"], message: string) {
    super(message);
    this.name = "QuotePricingError";
    this.code = code;
  }
}

const toCents = yuanToCents;

function line(
  input: Omit<QuoteLine, "informational"> & { informational?: boolean }
): QuoteLine {
  return { informational: false, ...input };
}

/**
 * 产品报价：确定性计价。所有金额先换算为“分”，每行单独取整。
 * 顺序：订阅原价 → 多年期折扣 → 席位阶梯折扣 → 人工折扣 → 税。
 */
function computeProductQuote(
  config: ProductQuoteConfig,
  rules: PriceBookRules,
  priceBookVersion: number
): QuoteBreakdown {
  const edition = rules.editions.find(item => item.key === config.editionKey);
  if (!edition) {
    throw new QuotePricingError(
      "UNKNOWN_EDITION",
      `价目表中不存在版本：${config.editionKey}`
    );
  }

  const term = rules.terms.find(item => item.months === config.termMonths);
  if (!term) {
    throw new QuotePricingError(
      "TERM_NOT_ALLOWED",
      `订阅期 ${config.termMonths} 个月不在价目表允许范围内（${rules.terms
        .map(item => item.months)
        .join("/")} 个月）`
    );
  }

  if (config.manualDiscountPercent > rules.discountPolicy.maxManualPercent) {
    throw new QuotePricingError(
      "DISCOUNT_TOO_HIGH",
      `人工折扣 ${config.manualDiscountPercent}% 超过上限 ${rules.discountPolicy.maxManualPercent}%`
    );
  }

  const selectedAddons = new Map<string, number>();
  for (const selection of config.addons) {
    if (selection.quantity <= 0) continue;
    if (selectedAddons.has(selection.key)) {
      throw new QuotePricingError(
        "DUPLICATE_ADDON",
        `增值服务重复选择：${selection.key}`
      );
    }
    const addon = rules.addons.find(item => item.key === selection.key);
    if (!addon) {
      throw new QuotePricingError(
        "UNKNOWN_ADDON",
        `价目表中不存在增值服务：${selection.key}`
      );
    }
    selectedAddons.set(selection.key, selection.quantity);
  }

  const lines: QuoteLine[] = [];

  const baseCents = toCents(edition.basePrice);
  lines.push(
    line({
      key: "base",
      label: `${edition.name}版本基础包`,
      category: "base",
      quantity: 1,
      unitPrice: edition.basePrice,
      amountCents: roundDecimalProduct([baseCents, config.termMonths], [12]),
      explanation: `含 ${edition.includedSeats} 席位、${edition.includedStorageGb} GB 存储、${edition.includedProjects} 个项目；按 ${config.termMonths} 个月计费`,
      ruleRef: `editions.${edition.key}.basePrice`,
    })
  );

  const extraSeats = Math.max(0, config.seats - edition.includedSeats);
  if (extraSeats > 0) {
    const unit = toCents(edition.seatUnitPrice);
    lines.push(
      line({
        key: "overage-seats",
        label: `超出席位 ${extraSeats} 个`,
        category: "overage",
        quantity: extraSeats,
        unitPrice: edition.seatUnitPrice,
        amountCents: roundDecimalProduct([unit, extraSeats, config.termMonths], [12]),
        explanation: `${config.seats} 席位 - 含 ${edition.includedSeats} 席位 = ${extraSeats} 个，每个 ${edition.seatUnitPrice} 元/年`,
        ruleRef: `editions.${edition.key}.seatUnitPrice`,
      })
    );
  }

  const extraStorage = Math.max(0, config.storageGb - edition.includedStorageGb);
  if (extraStorage > 0) {
    const unit = toCents(edition.storageUnitPricePerGb);
    lines.push(
      line({
        key: "overage-storage",
        label: `超出存储 ${extraStorage} GB`,
        category: "overage",
        quantity: extraStorage,
        unitPrice: edition.storageUnitPricePerGb,
        amountCents: roundDecimalProduct([unit, extraStorage, config.termMonths], [12]),
        explanation: `${config.storageGb} GB - 含 ${edition.includedStorageGb} GB = ${extraStorage} GB，每 GB ${edition.storageUnitPricePerGb} 元/年`,
        ruleRef: `editions.${edition.key}.storageUnitPricePerGb`,
      })
    );
  }

  const extraProjects = Math.max(0, config.projects - edition.includedProjects);
  if (extraProjects > 0) {
    const unit = toCents(edition.projectUnitPrice);
    lines.push(
      line({
        key: "overage-projects",
        label: `超出项目 ${extraProjects} 个`,
        category: "overage",
        quantity: extraProjects,
        unitPrice: edition.projectUnitPrice,
        amountCents: roundDecimalProduct([unit, extraProjects, config.termMonths], [12]),
        explanation: `${config.projects} 个项目 - 含 ${edition.includedProjects} 个 = ${extraProjects} 个，每个 ${edition.projectUnitPrice} 元/年`,
        ruleRef: `editions.${edition.key}.projectUnitPrice`,
      })
    );
  }

  let recurringGrossCents = sumCents(lines.map(item => item.amountCents));
  let oneTimeGrossCents = 0;

  for (const [key, quantity] of selectedAddons) {
    const addon = rules.addons.find(item => item.key === key)!;
    const unitCents = toCents(addon.price);
    let amountCents: number;
    let quantityLabel: string;
    let periodNote: string;
    switch (addon.unit) {
      case "one_time":
        amountCents = roundDecimalProduct([unitCents, quantity]);
        quantityLabel = `${quantity} 次`;
        periodNote = "一次性";
        break;
      case "per_month":
        amountCents = roundDecimalProduct([unitCents, quantity, config.termMonths]);
        quantityLabel = `${quantity} 项 × ${config.termMonths} 个月`;
        periodNote = "按月";
        break;
      case "per_year":
        amountCents = roundDecimalProduct([unitCents, quantity, config.termMonths], [12]);
        quantityLabel = `${quantity} 项 × ${config.termMonths} 个月`;
        periodNote = "按年";
        break;
      case "per_day":
        amountCents = roundDecimalProduct([unitCents, quantity]);
        quantityLabel = `${quantity} 天`;
        periodNote = "按天";
        break;
    }
    if (addon.unit === "one_time") {
      oneTimeGrossCents = sumCents([oneTimeGrossCents, amountCents]);
    } else {
      recurringGrossCents = sumCents([recurringGrossCents, amountCents]);
    }
    lines.push(
      line({
        key: `addon-${addon.key}`,
        label: addon.name,
        category: "addon",
        quantity,
        unitPrice: addon.price,
        amountCents,
        explanation: `${addon.name}（${periodNote}）${addon.price} 元 × ${quantityLabel}`,
        ruleRef: `addons.${addon.key}.price`,
      })
    );
  }

  const termDiscountCents = percentOfCents(recurringGrossCents, term.discountPercent);
  if (termDiscountCents > 0) {
    lines.push(
      line({
        key: "term-discount",
        label: `订阅期折扣 ${term.discountPercent}%`,
        category: "term_discount",
        quantity: 1,
        unitPrice: -termDiscountCents / 100,
        amountCents: -termDiscountCents,
        explanation: `${config.termMonths} 个月订阅享受 ${term.discountPercent}% 折扣（仅对订阅类费用）`,
        ruleRef: `terms.${config.termMonths}.discountPercent`,
      })
    );
  }

  const volumeTier = rules.volumeTiers
    .filter(item => item.minSeats <= config.seats)
    .sort((a, b) => b.minSeats - a.minSeats)[0];
  const volumeBaseCents = sumCents([recurringGrossCents, -termDiscountCents]);
  const volumeDiscountCents = volumeTier
    ? percentOfCents(volumeBaseCents, volumeTier.discountPercent)
    : 0;
  if (volumeDiscountCents > 0 && volumeTier) {
    lines.push(
      line({
        key: "volume-discount",
        label: `席位阶梯折扣 ${volumeTier.discountPercent}%`,
        category: "volume_discount",
        quantity: config.seats,
        unitPrice: -volumeDiscountCents / 100,
        amountCents: -volumeDiscountCents,
        explanation: `席位 ${config.seats} ≥ ${volumeTier.minSeats}，订阅类费用再享 ${volumeTier.discountPercent}% 折扣`,
        ruleRef: "volumeTiers",
      })
    );
  }

  const discountedRecurringCents = sumCents([recurringGrossCents, -termDiscountCents, -volumeDiscountCents]);
  const manualBaseCents = sumCents([discountedRecurringCents, oneTimeGrossCents]);
  const manualDiscountCents = percentOfCents(manualBaseCents, config.manualDiscountPercent);
  if (manualDiscountCents > 0) {
    lines.push(
      line({
        key: "manual-discount",
        label: `人工折扣 ${config.manualDiscountPercent}%`,
        category: "manual_discount",
        quantity: 1,
        unitPrice: -manualDiscountCents / 100,
        amountCents: -manualDiscountCents,
        explanation: `对折后金额统一人工折扣 ${config.manualDiscountPercent}%`,
        ruleRef: "discountPolicy",
      })
    );
  }

  const discountCents = sumCents([termDiscountCents, volumeDiscountCents, manualDiscountCents]);
  const netCents = sumCents([manualBaseCents, -manualDiscountCents]);
  const taxInclusive = config.taxMode === "inclusive";
  const taxCents = calculateTaxCents(netCents, rules.tax.rate, taxInclusive);
  lines.push(
    line({
      key: "tax",
      label: taxInclusive ? "含税金额（税率说明）" : "增值税",
      category: "tax",
      quantity: 1,
      unitPrice: taxCents / 100,
      amountCents: taxCents,
      informational: taxInclusive,
      explanation: taxInclusive
        ? `报价为含税价，其中税额约 ${(taxCents / 100).toFixed(2)} 元（税率 ${(
            rules.tax.rate * 100
          ).toFixed(1)}%）`
        : `按 ${(rules.tax.rate * 100).toFixed(1)}% 税率另计增值税`,
      ruleRef: "tax.rate",
    })
  );

  const subtotalCents = sumCents([recurringGrossCents, oneTimeGrossCents]);
  const totalCents = taxInclusive ? netCents : sumCents([netCents, taxCents]);
  const discountBreach =
    config.manualDiscountPercent > rules.discountPolicy.approvalThresholdPercent;
  const requiresApproval = discountBreach;
  const warnings: string[] = [];
  if (requiresApproval) {
    warnings.push(
      `人工折扣 ${config.manualDiscountPercent}% 超过 ${rules.discountPolicy.approvalThresholdPercent}% 审批阈值，请核对折扣后再发送`
    );
  }
  if (config.seats < 1) {
    warnings.push("至少需要 1 个席位");
  }

  return {
    pricingVersion: QUOTE_PRICING_VERSION,
    mode: "product",
    priceBookVersion,
    config: { ...config, mode: "product" },
    lines,
    totals: {
      recurringGrossCents,
      oneTimeGrossCents,
      subtotalCents,
      termDiscountCents,
      volumeDiscountCents,
      manualDiscountCents,
      discountCents,
      taxCents,
      totalCents,
      currency: "CNY",
    },
    flags: {
      requiresApproval,
      costUnknown: false,
      requiresApprovalFromDiscount: discountBreach,
      belowRedline: false,
      redlineBreaches: [],
      approvalThresholdPercent: rules.discountPolicy.approvalThresholdPercent,
      maxManualDiscountPercent: rules.discountPolicy.maxManualPercent,
    },
    warnings,
  };
}


/**
 * 项目报价：按阶段/角色的人天 × 人天单价，加费用项、项目管理费与风险预备金，
 * 再统一折扣与税。内部成本与毛利只用于内部测算，不进入对客金额。
 */
function computeMixedProjectQuote(config: ProjectQuoteConfig, rules: PriceBookRules, priceBookVersion: number): QuoteBreakdown {
  const items = config.mixedItems;
  const policy = config.mixedConfig;
  if (!items?.length || !policy) throw new QuotePricingError("EMPTY_SELECTION", "混合报价缺少条目或计价配置");
  const payable = decimalSum(100, -config.manualDiscountPercent);
  const reductions = items.map(item => decimalSum(100, -(item.discountPct ?? payable)));
  const maximum = rules.discountPolicy.maxManualPercent;
  if (config.manualDiscountPercent > maximum || reductions.some(pct => pct > maximum)) {
    throw new QuotePricingError("DISCOUNT_TOO_HIGH", `人工折扣超过上限 ${maximum}%`);
  }
  items.forEach(item => {
    if (itemEffortDays(item, policy) > 0 && !rules.laborRoles.some(role => role.key === item.roleId)) {
      throw new QuotePricingError("UNKNOWN_LABOR_ROLE", `条目「${item.name}」引用了不存在的人力角色：${item.roleId}`);
    }
  });
  const roles = rules.laborRoles.map(role => ({ id: role.key, name: role.name, pricePerDay: role.dailyRate, costPerDay: role.costDailyRate }));
  const summary = computeBuilderQuote(items, roles, payable, policy);
  // 与原价在政策边界产生的合法分值比较，避免半分舍入把恰好上限的折扣误判超限。
  const exceeds = (percent: number) => summary.lines.some(result =>
    result.revenueCents < percentOfCents(result.referenceRevenueCents, decimalSum(100, -percent)));
  if (exceeds(maximum)) throw new QuotePricingError("DISCOUNT_TOO_HIGH", `含一口价优惠的有效折扣超过上限 ${maximum}%`);
  const lines: QuoteLine[] = summary.lines.map(result => {
    const item = result.item;
    const role = roles.find(entry => entry.id === item.roleId);
    const moneyBased = item.kind === "hardware" || item.kind === "supply";
    const quantity = moneyBased ? itemQuantity(item) : result.effortDays;
    const metric = moneyBased
      ? `${quantity} ${item.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项"}`
      : `${result.effortDays} 人天`;
    const explanation = `${result.kindLabel}；计量 ${metric}；对外未税报价 ${(result.listRevenueCents / 100).toFixed(2)} 元；应付 ${item.discountPct ?? payable}%${item.note ? `；${item.note}` : ""}`;
    return line({
      key: `mixed-${item.id}`,
      sourceItemId: item.id,
      label: item.name,
      category: moneyBased ? "expense" : "labor",
      quantity,
      unitPrice: item.priceOverride != null && !moneyBased && result.effortDays > 0
        ? roundDecimalProduct([result.listRevenueCents], [result.effortDays]) / 100
        : moneyBased
          ? (item.unitPrice ?? (quantity > 0 ? result.listRevenue / quantity : result.listRevenue))
          : role?.pricePerDay ?? 0,
      amountCents: result.revenueCents,
      explanation: explanation.slice(0, 500),
      internalExplanation: `${result.kindLabel}；计量 ${metric}；附加成本 ${item.extraCost} 元；对外未税报价 ${result.listRevenue} 元；应付 ${item.discountPct ?? payable}%${item.note ? `；${item.note}` : ""}`.slice(0, 500),
      ruleRef: `mixedItems.${item.id}`,
    });
  });
  for (const category of TAX_CATEGORIES) {
    const entry = summary.taxBreakdown.find(item => item.category === category);
    if (!entry || entry.revenueCents <= 0) continue;
    const meta = TAX_CATEGORY_META[category];
    let key = `mixed-tax-${category}`;
    for (let suffix = 1; lines.some(item => item.key === key); suffix += 1) key = `mixed-tax-${category}-${suffix}`;
    lines.push(line({
      key,
      label: category === "tech_dev_0"
        ? "技术开发合同免税（0% 普票）"
        : `${meta.shortLabel.replace("%", "")}% 增值税`,
      category: "tax",
      quantity: 1,
      unitPrice: entry.taxCents / 100,
      amountCents: entry.taxCents,
      informational: category === "tech_dev_0",
      explanation: category === "tech_dev_0"
        ? "技术开发合同经科委备案免税，向客户开具 0% 普票，不另计增值税"
        : `按${meta.label}折后未税收入的 ${entry.ratePct}% 计税`,
      ruleRef: category === "tech_dev_0" ? "projectSettings.techDevTaxExempt" : `mixedConfig.${meta.configKey}`,
    }));
  }
  const threshold = rules.discountPolicy.approvalThresholdPercent;
  const discountBreach = Math.max(config.manualDiscountPercent, ...reductions) > threshold || exceeds(threshold);
  // 毛利红线一票否决：跌破任一软/硬分流红线都必须走主管审批，优先级高于折扣阈值。
  const redlineBreaches = summary.redlineBreaches.map(item => item.bucket);
  const belowRedline = redlineBreaches.length > 0;
  const requiresApproval = discountBreach || belowRedline;
  const warnings: string[] = [];
  if (belowRedline) warnings.push(`真实毛利率跌破红线（${summary.redlineBreaches.map(item => `${item.label} ${item.marginPct.toFixed(1)}% < ${item.floorPct}%`).join("；")}），必须先经主管审批`);
  if (discountBreach) warnings.push(`含一口价优惠的折扣超过 ${threshold}% 审批阈值，请核对折扣后再发送`);
  if (summary.missingCostRates) warnings.push("部分人力角色未配置内部成本单价，毛利测算不完整");
  const subtotalCents = summary.totals.referenceRevenueCents;
  const expenseCents = sumCents(items.map(item => toCents(item.extraCost)));
  return {
    pricingVersion: QUOTE_PRICING_VERSION, mode: "project", priceBookVersion, config, lines,
    totals: {
      recurringGrossCents: 0, oneTimeGrossCents: subtotalCents,
      subtotalCents, termDiscountCents: 0, volumeDiscountCents: 0,
      manualDiscountCents: summary.totals.effectiveDiscountCents, discountCents: summary.totals.effectiveDiscountCents,
      taxCents: summary.totals.taxCents, totalCents: summary.totals.totalCents, currency: "CNY",
    },
    projectSummary: {
      laborCents: sumCents([subtotalCents, -expenseCents]), expenseCents, overheadCents: 0,
      internalCostCents: summary.totals.costCents, missingCostRates: summary.missingCostRates,
      surchargeCents: summary.totals.surchargeCents,
      rebateCents: summary.totals.rebateCents,
      marginCents: summary.missingCostRates ? null : summary.totals.grossProfitCents,
      marginPercent: summary.missingCostRates ? null : summary.marginPct,
      belowMarginFloor: summary.missingCostRates ? null : belowRedline,
      softwareMarginPercent: summary.missingCostRates ? null : summary.serviceMarginPct,
      hardwareMarginPercent: summary.missingCostRates ? null : summary.hardwareMarginPct,
      softwareFloorPercent: summary.serviceFloorPct,
      hardwareFloorPercent: summary.hardwareFloorPct,
      redlineBreaches,
    },
    flags: {
      requiresApproval,
      costUnknown: summary.missingCostRates,
      approvalThresholdPercent: threshold,
      maxManualDiscountPercent: maximum,
      requiresApprovalFromDiscount: discountBreach,
      belowRedline,
      redlineBreaches,
    },
    warnings,
  };
}

function computeProjectQuote(
  config: ProjectQuoteConfig,
  rules: PriceBookRules,
  priceBookVersion: number
): QuoteBreakdown {
  if (config.mixedItems !== undefined) return computeMixedProjectQuote(config, rules, priceBookVersion);
  if (config.manualDiscountPercent > rules.discountPolicy.maxManualPercent) {
    throw new QuotePricingError(
      "DISCOUNT_TOO_HIGH",
      `人工折扣 ${config.manualDiscountPercent}% 超过上限 ${rules.discountPolicy.maxManualPercent}%`
    );
  }
  if (rules.laborRoles.length === 0) {
    throw new QuotePricingError(
      "MISSING_LABOR_RATES",
      "当前价目表尚未配置人力单价，请管理员先保存并启用人天单价"
    );
  }

  const lines: QuoteLine[] = [];
  let laborCents = 0;
  let internalCostCents = 0;
  let missingCostRates = false;
  let totalDays = 0;

  config.phases.forEach((phase, phaseIndex) => {
    phase.lines.forEach((item, lineIndex) => {
      const role = rules.laborRoles.find(entry => entry.key === item.roleKey);
      if (!role) {
        throw new QuotePricingError(
          "UNKNOWN_LABOR_ROLE",
          `阶段「${phase.name}」引用了不存在的人力角色：${item.roleKey}`
        );
      }
      const rateCents = toCents(role.dailyRate);
      const amountCents = roundDecimalProduct([rateCents, item.days]);
      laborCents = sumCents([laborCents, amountCents]);
      totalDays = decimalSum(totalDays, item.days);
      if (role.costDailyRate == null) {
        missingCostRates = true;
      } else {
        internalCostCents = sumCents([internalCostCents, roundDecimalProduct([toCents(role.costDailyRate), item.days])]);
      }
      lines.push(
        line({
          key: `labor-${phaseIndex}-${lineIndex}`,
          label: `${phase.name} / ${role.name}（${item.days} 人天）`,
          category: "labor",
          quantity: item.days,
          unitPrice: role.dailyRate,
          amountCents,
          explanation: `${role.name} ${item.days} 人天 × ${role.dailyRate} 元/人天${
            item.note ? `；${item.note}` : ""
          }`,
          ruleRef: `laborRoles.${role.key}.dailyRate`,
        })
      );
    });
  });

  let expenseCents = 0;
  config.expenses.forEach((selection, index) => {
    const expense = rules.expenses.find(entry => entry.key === selection.key);
    if (!expense) {
      throw new QuotePricingError(
        "UNKNOWN_EXPENSE",
        `价目表中不存在费用项：${selection.key}`
      );
    }
    const unitCents = toCents(expense.price);
    const amountCents = roundDecimalProduct([unitCents, selection.quantity]);
    expenseCents = sumCents([expenseCents, amountCents]);
    const unitLabel = {
      one_time: "一次性",
      per_day: "按天",
      per_unit: "按数量",
    }[expense.unit];
    lines.push(
      line({
        key: `expense-${index}-${expense.key}`,
        label: expense.name,
        category: "expense",
        quantity: selection.quantity,
        unitPrice: expense.price,
        amountCents,
        explanation: `${expense.name}（${unitLabel}）${expense.price} 元 × ${selection.quantity}`,
        ruleRef: `expenses.${expense.key}.price`,
      })
    );
  });

  const managementCents = percentOfCents(laborCents, rules.projectSettings.managementPercent);
  if (managementCents > 0) {
    lines.push(
      line({
        key: "project-management",
        label: `项目管理费 ${rules.projectSettings.managementPercent}%`,
        category: "overhead",
        quantity: 1,
        unitPrice: managementCents / 100,
        amountCents: managementCents,
        explanation: `按人力小计 ${(laborCents / 100).toFixed(2)} 元的 ${rules.projectSettings.managementPercent}% 计取`,
        ruleRef: "projectSettings.managementPercent",
      })
    );
  }

  const contingencyCents = percentOfCents(laborCents, rules.projectSettings.contingencyPercent);
  if (contingencyCents > 0) {
    lines.push(
      line({
        key: "project-contingency",
        label: `风险预备金 ${rules.projectSettings.contingencyPercent}%`,
        category: "contingency",
        quantity: 1,
        unitPrice: contingencyCents / 100,
        amountCents: contingencyCents,
        explanation: `按人力小计的 ${rules.projectSettings.contingencyPercent}% 预留风险缓冲`,
        ruleRef: "projectSettings.contingencyPercent",
      })
    );
  }

  const subtotalCents = sumCents([laborCents, expenseCents, managementCents, contingencyCents]);
  const manualDiscountCents = percentOfCents(subtotalCents, config.manualDiscountPercent);
  if (manualDiscountCents > 0) {
    lines.push(
      line({
        key: "manual-discount",
        label: `人工折扣 ${config.manualDiscountPercent}%`,
        category: "manual_discount",
        quantity: 1,
        unitPrice: -manualDiscountCents / 100,
        amountCents: -manualDiscountCents,
        explanation: `对项目小计统一人工折扣 ${config.manualDiscountPercent}%`,
        ruleRef: "discountPolicy",
      })
    );
  }

  const taxInclusive = config.taxMode === "inclusive";
  const netCents = sumCents([subtotalCents, -manualDiscountCents]);
  const taxCents = calculateTaxCents(netCents, rules.tax.rate, taxInclusive);
  lines.push(
    line({
      key: "tax",
      label: taxInclusive ? "含税金额（税率说明）" : "增值税",
      category: "tax",
      quantity: 1,
      unitPrice: taxCents / 100,
      amountCents: taxCents,
      informational: taxInclusive,
      explanation: taxInclusive
        ? `报价为含税价，其中税额约 ${(taxCents / 100).toFixed(2)} 元（税率 ${(
            rules.tax.rate * 100
          ).toFixed(1)}%）`
        : `按 ${(rules.tax.rate * 100).toFixed(1)}% 税率另计增值税`,
      ruleRef: "tax.rate",
    })
  );

  const totalCents = taxInclusive ? netCents : sumCents([netCents, taxCents]);
  const netRevenueCents = sumCents([netCents, taxInclusive ? -taxCents : 0]);
  // 旧阶段式项目报价没有税目分流，统一按软件/服务口径计综合附加税与 35% 红线。
  const legacyPolicy = builderTaxConfigFromRules(rules);
  const surchargeCents = percentOfCents(netRevenueCents, legacyPolicy.surchargeAndStampPct);
  const marginCents = sumCents([netRevenueCents, -internalCostCents, -surchargeCents]);
  const marginPercent = netRevenueCents > 0 ? marginCents / netRevenueCents * 100 : 0;
  const belowMarginFloor = !missingCostRates && marginPercent < legacyPolicy.marginFloorPct;
  const discountBreach =
    config.manualDiscountPercent > rules.discountPolicy.approvalThresholdPercent;
  const belowRedline = belowMarginFloor;
  const requiresApproval = discountBreach || belowRedline;
  const warnings: string[] = [];
  if (discountBreach) {
    warnings.push(
      `人工折扣 ${config.manualDiscountPercent}% 超过 ${rules.discountPolicy.approvalThresholdPercent}% 审批阈值，请核对折扣后再发送`
    );
  }
  if (belowMarginFloor) {
    warnings.push(
      `预计毛利率 ${marginPercent.toFixed(1)}% 低于底线 ${legacyPolicy.marginFloorPct}%，请复核报价`
    );
  }
  if (missingCostRates) {
    warnings.push("部分人力角色未配置内部成本单价，毛利测算可能偏高");
  }
  if (totalDays <= 0) {
    warnings.push("项目尚未投入任何人天");
  }

  return {
    pricingVersion: QUOTE_PRICING_VERSION,
    mode: "project",
    priceBookVersion,
    config,
    lines,
    totals: {
      recurringGrossCents: 0,
      oneTimeGrossCents: subtotalCents,
      subtotalCents,
      termDiscountCents: 0,
      volumeDiscountCents: 0,
      manualDiscountCents,
      discountCents: manualDiscountCents,
      taxCents,
      totalCents,
      currency: "CNY",
    },
    projectSummary: {
      laborCents,
      expenseCents,
      overheadCents: sumCents([managementCents, contingencyCents]),
      internalCostCents,
      missingCostRates,
      surchargeCents,
      rebateCents: 0,
      marginCents: missingCostRates ? null : marginCents,
      marginPercent: missingCostRates ? null : marginPercent,
      belowMarginFloor: missingCostRates ? null : belowMarginFloor,
      softwareMarginPercent: missingCostRates ? null : marginPercent,
      hardwareMarginPercent: null,
      softwareFloorPercent: legacyPolicy.marginFloorPct,
      hardwareFloorPercent: legacyPolicy.hardwareMarginFloorPct,
      redlineBreaches: belowRedline ? ["software" as const] : [],
    },
    flags: {
      requiresApproval,
      costUnknown: missingCostRates,
      approvalThresholdPercent: rules.discountPolicy.approvalThresholdPercent,
      maxManualDiscountPercent: rules.discountPolicy.maxManualPercent,
      requiresApprovalFromDiscount: discountBreach,
      belowRedline,
      redlineBreaches: belowRedline ? ["software" as const] : [],
    },
    warnings,
  };
}

/**
 * 统一入口：按 mode 分派到产品/项目计价，调用方无需感知具体规则。
 */
export function computeQuote(
  config: QuoteConfig,
  rules: PriceBookRules,
  priceBookVersion: number
): QuoteBreakdown {
  try {
    const parsedConfig = normalizeQuoteConfig(QuoteConfigSchema.parse(config));
    const parsedRules = PriceBookRulesSchema.parse(rules);
    const version = z.number().int().positive().parse(priceBookVersion);
    const breakdown = parsedConfig.mode === "project"
      ? computeProjectQuote(parsedConfig, parsedRules, version)
      : computeProductQuote(parsedConfig, parsedRules, version);
    return validateQuoteBreakdown(breakdown);
  } catch (error) {
    if (error instanceof MoneyRangeError) throw new QuotePricingError("AMOUNT_OUT_OF_RANGE", error.message);
    throw error;
  }
}

/** 递归排序对象键，保证同一输入生成同一字符串（用于内容指纹）。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(item => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(",")}}`;
}

/** 从价目表规则派生政策快照；undefined 只用于尚未加载价目表的 UI。 */
export function builderTaxConfigFromRules(rules: PriceBookRules | undefined): BuilderTaxConfig {
  if (!rules) return { ...DEFAULT_TAX_CONFIG };
  const parsed = PriceBookRulesSchema.parse(rules);
  return BuilderTaxConfigSchema.parse({
    serviceTaxPct: decimalProduct(parsed.tax.rate, 100),
    hardwareTaxPct: parsed.projectSettings.hardwareTaxPercent,
    softwareLicenseTaxPct: parsed.projectSettings.softwareLicenseTaxPercent,
    selfSoftwareEffectiveTaxPct: parsed.projectSettings.softwareEffectiveTaxPercent,
    surchargeAndStampPct: parsed.projectSettings.surchargeAndStampPercent,
    stampDutyPct: parsed.projectSettings.stampDutyPercent,
    daysPerMonth: parsed.projectSettings.daysPerMonth,
    marginFloorPct: parsed.projectSettings.marginFloorPercent,
    hardwareMarginFloorPct: parsed.projectSettings.hardwareMarginFloorPercent,
  });
}

/** 仅用于新报价/新修订；历史快照读取不可重新绑定到当前价目表。 */
export function bindQuoteConfigToPriceBook(config: QuoteConfig, rules: PriceBookRules): QuoteConfig {
  const parsed = QuoteConfigSchema.parse(config);
  if (parsed.mode !== "project" || parsed.mixedItems === undefined) return normalizeQuoteConfig(parsed);
  const policy = builderTaxConfigFromRules(rules);
  const bound = builderItemsToProjectConfig(parsed.mixedItems, decimalSum(100, -parsed.manualDiscountPercent), policy);
  return normalizeQuoteConfig(QuoteConfigSchema.parse({ ...bound, ...(parsed.estimateId ? { estimateId: parsed.estimateId } : {}) }));
}

/** 计算结果落库前的最终校验：自身 schema、安全整数及各金额恒等式。 */
export function validateQuoteBreakdown(breakdown: unknown): QuoteBreakdown {
  const result = QuoteBreakdownSchema.safeParse(breakdown);
  if (!result.success) throw new QuotePricingError("INVALID_BREAKDOWN", `报价结果未通过结构校验：${result.error.issues[0]?.message ?? "无效结果"}`);
  const parsed = result.data;
  const totals = parsed.totals;
  const check = (condition: boolean, message: string) => {
    if (!condition) throw new QuotePricingError("INVALID_BREAKDOWN", message);
  };
  try {
    check(new Set(parsed.lines.map(item => item.key)).size === parsed.lines.length, "报价明细 key 不能重复");
    check(sumCents(parsed.lines.filter(item => !item.informational).map(item => item.amountCents)) === totals.totalCents, "报价明细合计与总价不一致");
    check(sumCents([totals.recurringGrossCents, totals.oneTimeGrossCents]) === totals.subtotalCents, "报价小计不一致");
    check(sumCents([totals.termDiscountCents, totals.volumeDiscountCents, totals.manualDiscountCents]) === totals.discountCents, "报价折扣合计不一致");
    const revenueCents = sumCents([totals.subtotalCents, -totals.discountCents]);
    check(revenueCents >= 0 && Object.values(totals).every(value => typeof value !== "number" || value >= 0), "报价金额不能为负数");
    check(sumCents([revenueCents, parsed.config.taxMode === "exclusive" ? totals.taxCents : 0]) === totals.totalCents, "报价价税合计不一致");
    check(sumCents(parsed.lines.filter(item => item.category === "tax").map(item => item.amountCents)) === totals.taxCents, "报价税额合计不一致");
    const summary = parsed.projectSummary;
    if (summary) {
      check(sumCents([summary.laborCents, summary.expenseCents, summary.overheadCents]) === totals.subtotalCents, "项目分类小计不一致");
      check(summary.internalCostCents >= 0, "内部成本不能为负数");
      if (parsed.pricingVersion === QUOTE_PRICING_VERSION) {
        check(parsed.flags.costUnknown === summary.missingCostRates, "未知成本标记不一致");
        if (summary.missingCostRates) {
          check(summary.marginCents === null && summary.marginPercent === null && summary.belowMarginFloor === null, "未知成本不能给出确定毛利或达标结论");
        } else {
          const netRevenue = sumCents([revenueCents, parsed.config.taxMode === "inclusive" ? -totals.taxCents : 0]);
          const marginCents = sumCents([netRevenue, -summary.internalCostCents, -summary.surchargeCents, summary.rebateCents]);
          check(summary.marginCents === marginCents, "项目毛利金额与未税收入不一致");
          check(summary.marginPercent === (netRevenue > 0 ? marginCents / netRevenue * 100 : 0), "项目毛利比例不一致");
          check(summary.belowMarginFloor !== null, "成本已知时缺少毛利红线结论");
        }
      }
    } else check(parsed.mode !== "project", "项目报价缺少内部测算摘要");
  } catch (error) {
    if (error instanceof MoneyRangeError) throw new QuotePricingError("AMOUNT_OUT_OF_RANGE", error.message);
    throw error;
  }
  return parsed;
}

/** 归一化报价输入：列表项按 key 排序，便于指纹稳定；阶段保持人工顺序。 */
export function normalizeQuoteConfig(config: QuoteConfig): QuoteConfig {
  if (config.mode === "project") {
    return {
      ...config,
      phases: config.phases.map(phase => ({ ...phase, lines: phase.lines.map(item => ({ ...item })) })),
      ...(config.mixedItems !== undefined ? { mixedItems: config.mixedItems.map(item => ({ ...item })) } : {}),
      ...(config.mixedConfig ? { mixedConfig: { ...config.mixedConfig } } : {}),
      expenses: [...config.expenses]
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(item => ({ key: item.key, quantity: item.quantity })),
    };
  }
  return {
    ...config,
    addons: [...config.addons]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(item => ({ key: item.key, quantity: item.quantity })),
  };
}

/** 历史报价复现指纹：输入 + 价目表内容 + 计价引擎版本。 */
export function quoteFingerprintInput(
  config: QuoteConfig,
  priceBookHash: string
): Record<string, unknown> {
  return {
    pricingVersion: QUOTE_PRICING_VERSION,
    priceBookHash,
    config: normalizeQuoteConfig(config),
  };
}

export function quoteAddonUnitLabel(unit: PriceBookAddonUnit): string {
  return {
    one_time: "一次性",
    per_month: "元/月",
    per_year: "元/年",
    per_day: "元/天",
  }[unit];
}

// ── 全口径标准价目表种子：四大类默认值（幂等，只补不动） ──────────────

/** 人力与专家组种子：元/人天，默认税目 service_6。 */
export const PRICE_BOOK_LABOR_SEEDS: PriceBookLaborRole[] = [
  { key: "fde_junior", name: "初级 FDE 工程师", description: "基础交付、文档整理与现场支持", dailyRate: 2_600, costDailyRate: 1_400, unit: "per_person_day", taxCategory: "service_6" },
  { key: "fde_mid", name: "中级 FDE 工程师", description: "独立负责模块交付与联调", dailyRate: 3_600, costDailyRate: 1_900, unit: "per_person_day", taxCategory: "service_6" },
  { key: "fde_senior", name: "高级 FDE 工程师", description: "复杂场景交付与客户技术把关", dailyRate: 5_000, costDailyRate: 2_600, unit: "per_person_day", taxCategory: "service_6" },
  { key: "llm_expert", name: "大模型算法/推理专家", description: "模型选型、微调与推理性能调优", dailyRate: 6_500, costDailyRate: 3_200, unit: "per_person_day", taxCategory: "service_6" },
  { key: "principal_architect", name: "资深架构师/特邀讲师", description: "总体架构设计与高端培训授课", dailyRate: 7_200, costDailyRate: 3_500, unit: "per_person_day", taxCategory: "service_6" },
];

/** 硬件一体机 / 云与 Token / 软件 License 与差旅种子（元/台、元/套、元/月、元/年包、元/次）。 */
export const PRICE_BOOK_CATALOG_SEEDS: PriceBookCatalogItem[] = [
  {
    key: "appliance-light-inference", name: "轻量推理一体机节点（单/双卡）",
    description: "单机部署一体交付，含基础环境安装",
    category: "hardware", unit: "per_unit", listPrice: 68_000, costPrice: 60_000, taxCategory: "hardware_13",
  },
  {
    key: "appliance-train-8card", name: "标准大模型训推服务器（8卡昇腾910B/GPU）",
    description: "训推一体主机与随机交付辅材",
    category: "hardware", unit: "per_unit", listPrice: 205_000, costPrice: 180_000, taxCategory: "hardware_13",
  },
  {
    key: "network-rack-bundle", name: "高速组网与机柜辅材包（RoCE 交换机+光模块）",
    description: "集群组网交换机、光模块与机柜辅材",
    category: "hardware", unit: "per_set", listPrice: 30_000, costPrice: 25_000, taxCategory: "hardware_13",
  },
  {
    key: "token-annual-100m", name: "大模型 API Token 预充值年包（1 亿 Token 额度）",
    description: "按年包预充值，额度内不另计调用费",
    category: "cloud", unit: "per_year", listPrice: 18_000, costPrice: 12_000, taxCategory: "service_6",
  },
  {
    key: "gpu-cloud-card-month", name: "GPU/NPU 云算力容器租赁包（按卡月）",
    description: "按卡月计费，含镜像与基础运维",
    category: "cloud", unit: "per_month", listPrice: 20_000, costPrice: 15_000, taxCategory: "service_6",
  },
  {
    key: "cloud-host-vector-annual", name: "基础云主机与向量数据库年包（CPU+存储）",
    description: "CPU 云主机、对象存储与向量库年包",
    category: "cloud", unit: "per_year", listPrice: 24_000, costPrice: 18_000, taxCategory: "service_6",
  },
  {
    key: "license-multi-agent", name: "自研 Multi-Agent 平台/底座软件 License",
    description: "按套授权，享软件增值税即征即退",
    category: "software_expense", unit: "per_set", listPrice: 60_000, costPrice: 5_000, taxCategory: "software_license_13",
  },
  {
    key: "travel-onsite-package", name: "异地交付/培训差旅食宿包干",
    description: "按人天包干，含往返交通与食宿",
    category: "software_expense", unit: "per_person_day", listPrice: 1_000, costPrice: 800, taxCategory: "service_6",
  },
  {
    key: "security-audit-third-party", name: "第三方等保测评与安全审计服务",
    description: "按次采购第三方测评与整改建议",
    category: "software_expense", unit: "per_time", listPrice: 22_000, costPrice: 15_000, taxCategory: "service_6",
  },
];

/**
 * 幂等种子写入：只追加缺失条目，不覆盖管理员已维护的成本/报价/单位/税目。
 * 返回新增 key，便于审计与幂等测试断言。
 */
export function mergePriceBookCatalogSeeds(rules: PriceBookRules): {
  rules: PriceBookRules;
  addedLaborKeys: string[];
  addedCatalogKeys: string[];
} {
  const laborKeys = new Set(rules.laborRoles.map(role => role.key));
  const catalogKeys = new Set(rules.catalogItems.map(item => item.key));
  const addedLabor = PRICE_BOOK_LABOR_SEEDS.filter(role => !laborKeys.has(role.key));
  const addedCatalog = PRICE_BOOK_CATALOG_SEEDS.filter(item => !catalogKeys.has(item.key));
  if (!addedLabor.length && !addedCatalog.length) {
    return { rules, addedLaborKeys: [], addedCatalogKeys: [] };
  }
  const merged = PriceBookRulesSchema.parse({
    ...rules,
    laborRoles: [...rules.laborRoles, ...addedLabor],
    catalogItems: [...rules.catalogItems, ...addedCatalog],
  });
  return {
    rules: merged,
    addedLaborKeys: addedLabor.map(role => role.key),
    addedCatalogKeys: addedCatalog.map(item => item.key),
  };
}

/** 报价页点选用的价目表条目（四大类统一结构，人力复用角色单价）。 */
export type PriceBookCatalogEntry = {
  key: string;
  name: string;
  description?: string;
  category: PriceBookCatalogCategory;
  unit: PriceBookCatalogUnit;
  listPrice: number;
  costPrice?: number;
  taxCategory: TaxCategory;
  laborRoleKey?: string;
};

/** 人月展示价 = 人天单价 × 人月折算工作日；计价仍以人天为准，不存第二份单价。 */
export function priceBookCatalogEntries(rules: PriceBookRules): PriceBookCatalogEntry[] {
  const parsed = PriceBookRulesSchema.parse(rules);
  const daysPerMonth = parsed.projectSettings.daysPerMonth;
  const monthly = (dailyRate: number) => decimalProduct(dailyRate, daysPerMonth);
  const labor: PriceBookCatalogEntry[] = parsed.laborRoles.map(role => {
    const perMonth = role.unit === "per_person_month";
    return {
      key: role.key,
      name: role.name,
      description: role.description,
      category: "labor",
      unit: perMonth ? "per_person_month" : "per_person_day",
      listPrice: perMonth ? monthly(role.dailyRate) : role.dailyRate,
      costPrice: role.costDailyRate == null ? undefined : (perMonth ? monthly(role.costDailyRate) : role.costDailyRate),
      taxCategory: role.taxCategory ?? "service_6",
      laborRoleKey: role.key,
    };
  });
  return [
    ...labor,
    ...parsed.catalogItems.map(item => ({
      key: item.key,
      name: item.name,
      description: item.description,
      category: item.category,
      unit: item.unit,
      listPrice: item.listPrice,
      costPrice: item.costPrice,
      taxCategory: item.taxCategory,
    })),
  ];
}

/** 记忆AI 产品默认价目表；真实价格可由管理员在“价目表”中调整并启用新版本。 */
export function defaultPriceBookRules(): PriceBookRules {
  return {
    currency: "CNY",
    editions: [
      {
        key: "standard",
        name: "标准版",
        description: "适合单个团队的知识沉淀与项目记忆试点",
        basePrice: 98_000,
        includedSeats: 20,
        includedStorageGb: 500,
        includedProjects: 5,
        seatUnitPrice: 1_200,
        storageUnitPricePerGb: 20,
        projectUnitPrice: 8_000,
      },
      {
        key: "professional",
        name: "专业版",
        description: "适合多项目并行、需要 AI 复盘与交付追溯的团队",
        basePrice: 198_000,
        includedSeats: 50,
        includedStorageGb: 2_000,
        includedProjects: 15,
        seatUnitPrice: 1_000,
        storageUnitPricePerGb: 15,
        projectUnitPrice: 6_000,
      },
      {
        key: "enterprise",
        name: "企业版",
        description: "适合多部门共享记忆、需要私有化与专属支持的组织",
        basePrice: 398_000,
        includedSeats: 100,
        includedStorageGb: 5_000,
        includedProjects: 40,
        seatUnitPrice: 800,
        storageUnitPricePerGb: 10,
        projectUnitPrice: 4_000,
      },
    ],
    addons: [
      {
        key: "implementation",
        name: "实施与知识迁移服务",
        description: "历史资料导入、字段映射、上线陪跑",
        unit: "one_time",
        price: 30_000,
      },
      {
        key: "training",
        name: "团队培训",
        description: "按天计费的现场或远程培训",
        unit: "per_day",
        price: 6_000,
      },
      {
        key: "dedicated_support",
        name: "专属客户成功支持",
        description: "专属群 + 每月复盘",
        unit: "per_month",
        price: 15_000,
      },
      {
        key: "extra_backup",
        name: "增强备份与归档",
        description: "独立备份空间与审计导出",
        unit: "per_year",
        price: 12_000,
      },
    ],
    terms: [
      { months: 12, discountPercent: 0 },
      { months: 24, discountPercent: 3 },
      { months: 36, discountPercent: 6 },
    ],
    volumeTiers: [
      { minSeats: 50, discountPercent: 5 },
      { minSeats: 100, discountPercent: 8 },
      { minSeats: 200, discountPercent: 12 },
    ],
    laborRoles: [
      { key: "project_manager", name: "项目经理", description: "计划、协调、客户沟通", dailyRate: 4_800, costDailyRate: 2_600 },
      { key: "solution_architect", name: "解决方案架构师", description: "方案设计与技术把关", dailyRate: 6_500, costDailyRate: 3_800 },
      { key: "fde_engineer", name: "FDE 工程师", description: "现场交付与客户协作", dailyRate: 5_000, costDailyRate: 2_800 },
      { key: "developer", name: "开发工程师", description: "功能开发与集成", dailyRate: 4_200, costDailyRate: 2_400 },
      { key: "qa_engineer", name: "测试工程师", description: "测试与质量保障", dailyRate: 3_800, costDailyRate: 2_000 },
      { key: "implementation_consultant", name: "实施顾问", description: "上线支持与培训", dailyRate: 4_000, costDailyRate: 2_200 },
      // 四大类全口径价目表种子：人力与专家组（元/人天，默认税目 service_6）
      ...PRICE_BOOK_LABOR_SEEDS,
    ],
    catalogItems: [...PRICE_BOOK_CATALOG_SEEDS],
    expenses: [
      { key: "travel", name: "差旅与驻场", description: "按人天或按次估算", unit: "per_day", price: 1_200 },
      { key: "hardware", name: "项目硬件/设备", description: "服务器、终端等", unit: "per_unit", price: 15_000 },
      { key: "third_party", name: "第三方服务", description: "外部数据、模型或软件许可", unit: "one_time", price: 20_000 },
    ],
    projectSettings: {
      managementPercent: 8,
      contingencyPercent: 5,
      marginFloorPercent: 35,
      hardwareTaxPercent: 13,
      hardwareMarginFloorPercent: 8,
      softwareLicenseTaxPercent: 13,
      softwareEffectiveTaxPercent: 3,
      surchargeAndStampPercent: 0.8,
      stampDutyPercent: 0.03,
      daysPerMonth: 20,
    },
    discountPolicy: {
      maxManualPercent: 20,
      approvalThresholdPercent: 10,
    },
    tax: { rate: 0.06 },
  };
}

export function defaultPriceBookName(): string {
  return "FDE 标准价目表";
}

export const QuoteStatusSchema = z.enum([
  "draft",
  "pending_approval",
  "approved",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "archived",
]);
export type QuoteStatus = z.infer<typeof QuoteStatusSchema>;

export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  draft: "草稿",
  pending_approval: "待审批",
  approved: "已批准待发送",
  sent: "已发送",
  accepted: "已成交",
  rejected: "已拒绝",
  expired: "已过期",
  archived: "已归档",
};

/** 允许的状态流转；审批门槛在服务端额外校验。 */
export const QUOTE_STATUS_TRANSITIONS: Record<QuoteStatus, QuoteStatus[]> = {
  draft: ["pending_approval", "sent", "archived"],
  pending_approval: ["approved", "draft"],
  approved: ["sent"],
  sent: ["accepted", "rejected", "expired"],
  accepted: ["archived"],
  rejected: ["draft", "archived"],
  expired: ["draft"],
  archived: [],
};

export function canTransitionQuoteStatus(
  from: QuoteStatus,
  to: QuoteStatus
): boolean {
  if (from === to) return false;
  return (QUOTE_STATUS_TRANSITIONS[from] ?? []).includes(to);
}

/**
 * 可删除（软删除）的报价状态。
 * 只有还在「草稿 / 测算中」阶段的报价允许删除；一旦提交审批或已发送给客户，
 * 报价就变成对外承诺的一部分，只能归档、不能隐藏。
 */
export const QUOTE_DELETABLE_STATUSES: readonly QuoteStatus[] = ["draft"];

export function canDeleteQuoteStatus(status: QuoteStatus | string): boolean {
  return QUOTE_DELETABLE_STATUSES.includes(status as QuoteStatus);
}

/** 列表/回收站筛选用的特殊取值：不是报价状态，只是「已删除」这一层筛选。 */
export const QUOTE_DELETED_FILTER = "deleted" as const;
export const QuoteListStatusFilterSchema = z.union([
  QuoteStatusSchema,
  z.literal(QUOTE_DELETED_FILTER),
]);
export type QuoteListStatusFilter = z.infer<typeof QuoteListStatusFilterSchema>;
