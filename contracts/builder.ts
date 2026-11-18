/**
 * 三合一混合报价计价层（Builder）。
 *
 * 依据 PRD §4 模块二：
 * - 定制开发 / 技术培训 / 外包驻场 三类条目可混排
 * - 混合税率：服务类 6%、硬件/算力代采 13%，按行 taxCategory 分别汇总
 * - 实时毛利：M = (R_service + R_hw - ΣC_i) / (R_service + R_hw)
 * - 目标含税一口价反向推算整单折扣率：discountPct = round(G_target / G_full × 1000) / 10
 *
 * 纯函数、确定性；条目金额口径与价目表解耦（人天单价由前端费率/价目表提供）。
 */
import { z } from "zod";
import { decimalProduct, decimalSum, percentOfCents, roundDecimalProduct, sumCents, yuanToCents } from "./money";

export const BUILDER_PRICING_VERSION = "builder-pricing-v4";
export const MAX_BUILDER_ITEMS = 200;

export const BuilderItemKindSchema = z.enum(["custom", "training", "outsourcing", "hardware", "supply"]);
export type BuilderItemKind = z.infer<typeof BuilderItemKindSchema>;

/**
 * 计价单位：全口径价目表（人力/硬件/云与 Token/软件与差旅）统一用同一套单位枚举。
 * 只有 supply 与 hardware 的按量行使用数量 × 单价，人力行仍按人天 × 人天单价计算。
 */
export const BUILDER_UNITS = ["per_person_day", "per_person_month", "per_unit", "per_set", "per_month", "per_year", "per_time"] as const;
export const BuilderUnitSchema = z.enum(BUILDER_UNITS);
export type BuilderUnit = z.infer<typeof BuilderUnitSchema>;

export const BUILDER_UNIT_LABEL: Record<BuilderUnit, { label: string; short: string }> = {
  per_person_day: { label: "元/人天", short: "人天" },
  per_person_month: { label: "元/人月", short: "人月" },
  per_unit: { label: "元/台", short: "台" },
  per_set: { label: "元/套", short: "套" },
  per_month: { label: "元/月", short: "月" },
  per_year: { label: "元/年包", short: "年" },
  per_time: { label: "元/次", short: "次" },
};

/** 价目表分组：与「报价 → 价目表」四个 Tab 一一对应。 */
export const BUILDER_CATALOG_CATEGORIES = ["labor", "hardware", "cloud", "software_expense"] as const;
export const BuilderCatalogCategorySchema = z.enum(BUILDER_CATALOG_CATEGORIES);
export type BuilderCatalogCategory = z.infer<typeof BuilderCatalogCategorySchema>;

export const BUILDER_CATALOG_CATEGORY_LABEL: Record<BuilderCatalogCategory, { label: string; hint: string }> = {
  labor: { label: "人力与专家组", hint: "按人天 / 人月计价" },
  hardware: { label: "算力硬件与一体机组", hint: "按台 / 套计价，适用 8% 硬件红线" },
  cloud: { label: "云主机与 Token 流量组", hint: "按月 / 年包计价" },
  software_expense: { label: "自研软件 License 与差旅杂费组", hint: "按套 / 人天 / 次计价" },
};

/** 税目：service 6%（定制/培训/外包）、hardware 13%（算力/服务器代采）。 */
export const TAX_CATEGORIES = ["service_6", "hardware_13", "software_license_13", "tech_dev_0"] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/**
 * 历史税目值迁移规则：旧版只有 service / hardware 两项。
 * 读取时映射为 service_6 / hardware_13；未知值不会被静默改写，交给 zod 报错。
 */
export const LEGACY_TAX_CATEGORY_ALIASES: Record<string, TaxCategory> = {
  service: "service_6",
  hardware: "hardware_13",
};

export const TaxCategorySchema = z.preprocess(
  value => (typeof value === "string" && LEGACY_TAX_CATEGORY_ALIASES[value]) || value,
  z.enum(TAX_CATEGORIES)
);

/** 税目元数据：对外文案、红线归集口径与计税参数来源。 */
export const TAX_CATEGORY_META: Record<
  TaxCategory,
  { label: string; shortLabel: string; redlineBucket: "software" | "hardware"; configKey: keyof BuilderTaxConfig }
> = {
  service_6: { label: "技术服务/培训/外包（专票）", shortLabel: "服务 6%", redlineBucket: "software", configKey: "serviceTaxPct" },
  hardware_13: { label: "硬件设备代采（专票）", shortLabel: "硬件 13%", redlineBucket: "hardware", configKey: "hardwareTaxPct" },
  software_license_13: { label: "自研软件产品 License（专票）", shortLabel: "软件 13%", redlineBucket: "software", configKey: "softwareLicenseTaxPct" },
  tech_dev_0: { label: "技术开发合同（免税普票）", shortLabel: "技术开发 0%", redlineBucket: "software", configKey: "serviceTaxPct" },
};

export const TAX_CATEGORY_OPTIONS = TAX_CATEGORIES.map(value => ({ value, ...TAX_CATEGORY_META[value] }));

export const BuilderItemSchema = z.object({
  id: z.string().min(1).max(80),
  kind: BuilderItemKindSchema,
  name: z.string().trim().min(1).max(200),
  note: z.string().trim().max(400).default(""),
  /** 计费角色 key（映射到费率表/价目表人力角色） */
  roleId: z.string().trim().max(80).default(""),
  taxCategory: TaxCategorySchema.default("service_6"),
  /** 人天（定制/培训） */
  days: z.number().min(0).max(10_000).default(0),
  /** 复杂度/备课系数 */
  factor: z.number().min(0.1).max(5).default(1),
  /** 外包驻场：投入人数 */
  headcount: z.number().int().min(0).max(1000).default(0),
  /** 外包驻场：服务周期（月） */
  months: z.number().min(0).max(120).default(0),
  /** 附加成本（差旅/算力/月度补贴，元） */
  extraCost: z.number().min(0).max(100_000_000).default(0),
  /** 行级折扣（%），默认继承整单折扣 */
  discountPct: z.number().min(0).max(100).nullable().default(null),
  /** 行级对外未税原价（折前，元）；空值表示按价目表自动计算。 */
  priceOverride: z.number().min(0).max(100_000_000).nullable().optional(),
  /** 按量计费行的数量（台/套/月/年包/次）；缺省按 1 计。 */
  quantity: z.number().min(0).max(1_000_000).optional(),
  /** 价目表计价单位；仅用于展示与对客说明，计价口径仍走各自的确定性公式。 */
  unit: BuilderUnitSchema.optional(),
  /** 按量计费行的对外未税单价（元/单位）。 */
  unitPrice: z.number().min(0).max(100_000_000).nullable().optional(),
  /** 按量计费行的内部成本单价（元/单位）；空值表示成本待补全。 */
  unitCost: z.number().min(0).max(100_000_000).nullable().optional(),
  /** 来源价目表条目 key，用于追溯「这一行是从哪条标准价目表插入的」。 */
  catalogKey: z.string().trim().max(80).optional(),
  /** 来源价目表分组；labor 行走人力角色单价，其余走数量 × 单价。 */
  catalogCategory: BuilderCatalogCategorySchema.optional(),
});
export type BuilderItem = z.infer<typeof BuilderItemSchema>;

/** 按量计费（数量 × 单价）的行类型：supply 全部、hardware 的价目表行。 */
export function isMoneyBasedItem(item: BuilderItem): boolean {
  return item.kind === "hardware" || item.kind === "supply";
}

/** 数量缺省 1，保证历史数据与未填数量的行口径不变。 */
export function itemQuantity(item: BuilderItem): number {
  return item.quantity ?? 1;
}

export const BuilderItemsSchema = z.array(BuilderItemSchema).max(MAX_BUILDER_ITEMS).superRefine((items, ctx) => {
  const ids = new Set<string>();
  items.forEach((item, index) => {
    if (ids.has(item.id)) ctx.addIssue({ code: "custom", path: [index, "id"], message: "条目 id 不能重复" });
    ids.add(item.id);
  });
});

export const BuilderRoleSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  /** 未配置成本时保留未知状态，不推测成本率。 */
  costPerDay: z.number().min(0).max(100_000_000).nullable().optional(),
  pricePerDay: z.number().min(0).max(100_000_000),
});
export type BuilderRole = z.infer<typeof BuilderRoleSchema>;

/** 税费与核算参数；全部由管理员在价目表面板维护，前后端共用同一份定义。 */
export const BuilderTaxConfigSchema = z
  .object({
    serviceTaxPct: z.number().min(0).max(100).default(6),
    hardwareTaxPct: z.number().min(0).max(100).default(13),
    /** 自研软件产品对外开票税率（专票），默认 13%。 */
    softwareLicenseTaxPct: z.number().min(0).max(100).default(13),
    /** 软件产品增值税即征即退后的实际税负（默认 3%），用于推导退税红利。 */
    selfSoftwareEffectiveTaxPct: z.number().min(0).max(100).default(3),
    /** 内部附加税及印花税综合率；服务/硬件/软件类适用的综合率。 */
    surchargeAndStampPct: z.number().min(0).max(100).default(0.8),
    /** 技术开发合同免税，仅保留万分之三的印花税。 */
    stampDutyPct: z.number().min(0).max(100).default(0.03),
    /** 人月折算工作日，默认 20 天/月。 */
    daysPerMonth: z.number().positive().max(366).default(20),
    /** 软件/服务毛利红线（%）。 */
    marginFloorPct: z.number().min(0).max(100).default(35),
    /** 硬件代采毛利红线（%）。 */
    hardwareMarginFloorPct: z.number().min(0).max(100).default(8),
  })
  .superRefine((config, ctx) => {
    if (config.selfSoftwareEffectiveTaxPct > config.softwareLicenseTaxPct) {
      ctx.addIssue({
        code: "custom",
        path: ["selfSoftwareEffectiveTaxPct"],
        message: "软件退税后实际税负不能高于对外开票税率，否则会出现负向退税",
      });
    }
    if (config.stampDutyPct > config.surchargeAndStampPct) {
      ctx.addIssue({
        code: "custom",
        path: ["stampDutyPct"],
        message: "免税项印花税率不能高于综合附加税率",
      });
    }
  });
export type BuilderTaxConfig = z.infer<typeof BuilderTaxConfigSchema>;

export const DEFAULT_TAX_CONFIG: BuilderTaxConfig = {
  serviceTaxPct: 6,
  hardwareTaxPct: 13,
  softwareLicenseTaxPct: 13,
  selfSoftwareEffectiveTaxPct: 3,
  surchargeAndStampPct: 0.8,
  stampDutyPct: 0.03,
  daysPerMonth: 20,
  marginFloorPct: 35,
  hardwareMarginFloorPct: 8,
};

/** 税目适用的增值税率（%）；tech_dev_0 按政策固定为 0，不开放为人工参数。 */
export function taxCategoryRate(category: TaxCategory, config: BuilderTaxConfig): number {
  switch (category) {
    case "service_6": return config.serviceTaxPct;
    case "hardware_13": return config.hardwareTaxPct;
    case "software_license_13": return config.softwareLicenseTaxPct;
    case "tech_dev_0": return 0;
  }
}

/** 软件即征即退红利比例 = 开票税率 − 退税后实际税负，默认 13% − 3% = 10%。 */
export function softwareRebatePct(config: BuilderTaxConfig): number {
  return decimalSum(config.softwareLicenseTaxPct, -config.selfSoftwareEffectiveTaxPct);
}

/** 税目适用的附加税及印花税综合率：免税技术开发只计万分之三印花税。 */
export function taxCategorySurchargePct(category: TaxCategory, config: BuilderTaxConfig): number {
  return category === "tech_dev_0" ? config.stampDutyPct : config.surchargeAndStampPct;
}

/** 税目适用的毛利红线：硬件代采走 8%，服务/软件/技术开发走 35%。 */
export function taxCategoryFloorPct(category: TaxCategory, config: BuilderTaxConfig): number {
  return TAX_CATEGORY_META[category].redlineBucket === "hardware"
    ? config.hardwareMarginFloorPct
    : config.marginFloorPct;
}

export const REDLINE_BUCKET_LABEL: Record<"software" | "hardware", string> = {
  software: "软件与服务",
  hardware: "硬件代采",
};

export const KIND_LABEL: Record<BuilderItemKind, string> = {
  custom: "定制化项目",
  training: "技术培训",
  outsourcing: "外包驻场",
  hardware: "硬件代采",
  supply: "按量计费",
};

/** 明细行展示标签：价目表按量行优先显示所属分组，避免都叫「按量计费」。 */
export function itemKindLabel(item: BuilderItem): string {
  if (item.catalogCategory && item.kind === "supply") return BUILDER_CATALOG_CATEGORY_LABEL[item.catalogCategory].label.replace(/组$/u, "");
  return KIND_LABEL[item.kind];
}

/** 保留精确工作量；硬件按金额计费，不产生隐式人天。 */
export function itemEffortDays(item: BuilderItem, config: BuilderTaxConfig): number {
  if (item.kind === "hardware" || item.kind === "supply") return 0;
  if (item.kind === "outsourcing") return decimalProduct(item.headcount, item.months, config.daysPerMonth);
  return decimalProduct(item.days, item.factor);
}

function effortFactors(item: BuilderItem, config: BuilderTaxConfig): number[] {
  if (item.kind === "hardware" || item.kind === "supply") return [0];
  return item.kind === "outsourcing" ? [item.headcount, item.months, config.daysPerMonth] : [item.days, item.factor];
}

function itemAmountCents(item: BuilderItem, dailyRate: number, config: BuilderTaxConfig): number {
  return sumCents([roundDecimalProduct([yuanToCents(dailyRate), ...effortFactors(item, config)]), yuanToCents(item.extraCost)]);
}

/** 按量计费行的数量 × 单价（分）；未填单价时返回 0，由调用方回落到人工一口价。 */
export function itemUnitAmountCents(unitPriceYuan: number | null | undefined, item: BuilderItem): number {
  if (unitPriceYuan == null) return 0;
  return roundDecimalProduct([yuanToCents(unitPriceYuan), itemQuantity(item)]);
}

/** 先把单价与附加成本换成分，再按原始十进制工作量逐行取整。 */
export function itemCost(item: BuilderItem, role: BuilderRole | undefined, config: BuilderTaxConfig): number {
  if (isMoneyBasedItem(item) && item.unitCost != null) return sumCents([itemUnitAmountCents(item.unitCost, item), yuanToCents(item.extraCost)]) / 100;
  return itemAmountCents(item, role?.costPerDay ?? 0, config) / 100;
}

export function itemUnitPrice(item: BuilderItem, role: BuilderRole | undefined, config: BuilderTaxConfig): number {
  if (isMoneyBasedItem(item) && item.unitPrice != null) return roundDecimalProduct([yuanToCents(item.unitPrice), itemQuantity(item)]) / 100;
  return (item.priceOverride != null ? yuanToCents(item.priceOverride) : itemAmountCents(item, role?.pricePerDay ?? 0, config)) / 100;
}

export type BuilderLineResult = {
  item: BuilderItem;
  kindLabel: string;
  effortDays: number;
  cost: number;
  /** 折后未税收入（元） */
  revenue: number;
  /** 原价未税收入（元） */
  listRevenue: number;
  taxCategory: TaxCategory;
  listRevenueCents: number;
  /** 折扣政策比较基价：价目表自动价与人工覆盖价中的较高值。 */
  referenceRevenueCents: number;
  revenueCents: number;
  costCents: number;
  missingCostRate: boolean;
  /** 税额（元）= 折后未税收入 × 税目税率 */
  tax: number;
  taxCents: number;
  /** 附加税及印花税（元） */
  surcharge: number;
  surchargeCents: number;
  /** 软件即征即退红利（元），仅 software_license_13 适用 */
  rebate: number;
  rebateCents: number;
  /** 真实毛利额（元）= R − C − S + B */
  margin: number;
  marginCents: number;
  marginPct: number;
  /** 该行适用的毛利红线（%） */
  floorPct: number;
  /** 成本已知且跌破红线；成本未知时为 false（不给出确定结论） */
  belowFloor: boolean;
};

/** 按红线归集口径分流的小计：软件与服务 / 硬件代采分别核算，不混算。 */
export type BuilderRedlineBucket = {
  bucket: "software" | "hardware";
  label: string;
  revenueCents: number;
  taxCents: number;
  surchargeCents: number;
  rebateCents: number;
  costCents: number;
  grossProfitCents: number;
  /** 成本未知时给 null，不做达标/跌破裁决 */
  marginPct: number | null;
  floorPct: number;
  knownCost: boolean;
  belowFloor: boolean;
};

export type BuilderTaxBreakdownEntry = {
  category: TaxCategory;
  revenueCents: number;
  taxCents: number;
  ratePct: number;
  surchargeCents: number;
  rebateCents: number;
};

export type BuilderSummary = {
  pricingVersion: string;
  lines: BuilderLineResult[];
  /** 软件与服务类（service_6 / software_license_13 / tech_dev_0）未税收入（元） */
  serviceRevenue: number;
  /** 硬件类未税收入（元） */
  hardwareRevenue: number;
  /** 未税总收入（元） */
  netRevenue: number;
  /** 软件与服务类税额（元） */
  serviceTax: number;
  /** 硬件类税额（元） */
  hardwareTax: number;
  /** 总税额（元） */
  totalTax: number;
  /** 含税总价（元） */
  grandTotal: number;
  /** 原价含税总价（未打折） */
  listGrandTotal: number;
  /** 总成本（元） */
  totalCost: number;
  /** 附加税及印花税合计（元） */
  totalSurcharge: number;
  /** 软件即征即退红利合计（元） */
  totalRebate: number;
  /** 真实毛利额（元）= 未税收入 − 成本 − 附加税 + 退税红利 */
  grossProfit: number;
  /** 真实毛利率（%） */
  marginPct: number;
  /** 任一分流红线被跌破（成本未知时为 false） */
  belowFloor: boolean;
  /** 跌破的具体红线，用于审批理由与提示 */
  redlineBreaches: Array<{ bucket: "software" | "hardware"; label: string; marginPct: number; floorPct: number }>;
  /** 软件与服务红线（%） */
  serviceFloorPct: number;
  /** 硬件代采红线（%） */
  hardwareFloorPct: number;
  /** 软件与服务分流毛利率（%），成本未知时为 null */
  serviceMarginPct: number | null;
  /** 硬件代采分流毛利率（%），成本未知时为 null */
  hardwareMarginPct: number | null;
  /** 软/硬分流明细 */
  buckets: { software: BuilderRedlineBucket; hardware: BuilderRedlineBucket };
  /** 四个税目的收入、税额与附加税明细 */
  taxBreakdown: BuilderTaxBreakdownEntry[];
  missingCostRates: boolean;
  /** 前后端共用的整数分口径，避免二次舍入。 */
  totals: {
    listRevenueCents: number;
    /** 含覆盖价优惠的政策基价；现有 listRevenueCents 仍是覆盖后的折前价。 */
    referenceRevenueCents: number;
    effectiveDiscountCents: number;
    revenueCents: number;
    discountCents: number;
    serviceTaxCents: number;
    hardwareTaxCents: number;
    taxCents: number;
    totalCents: number;
    costCents: number;
    surchargeCents: number;
    rebateCents: number;
    grossProfitCents: number;
  };
};

/** 计算整单混合报价与毛利。 */
export function computeBuilderQuote(
  items: BuilderItem[],
  roles: BuilderRole[],
  discountPct: number,
  config: BuilderTaxConfig = DEFAULT_TAX_CONFIG
): BuilderSummary {
  items = BuilderItemsSchema.parse(items);
  roles = z.array(BuilderRoleSchema).max(100).parse(roles);
  discountPct = z.number().min(0).max(100).parse(discountPct);
  config = BuilderTaxConfigSchema.parse(config);
  const roleMap = new Map(roles.map(role => [role.id, role]));
  if (roleMap.size !== roles.length) throw new Error("人力角色 id 不能重复");
  const lines: BuilderLineResult[] = items.map(item => {
    const role = roleMap.get(item.roleId);
    const effortDays = itemEffortDays(item, config);
    const moneyBased = isMoneyBasedItem(item);
    const unitRevenueCents = moneyBased ? itemUnitAmountCents(item.unitPrice, item) : 0;
    const unitCostCents = moneyBased ? itemUnitAmountCents(item.unitCost, item) : 0;
    // 按量行：数量 × 单价；未填价目表单价时回落到人工一口价与原口径（采购金额只计成本）。
    const costCents = moneyBased && item.unitCost != null
      ? sumCents([unitCostCents, yuanToCents(item.extraCost)])
      : itemAmountCents(item, role?.costPerDay ?? 0, config);
    const catalogCents = moneyBased && item.unitPrice != null
      ? sumCents([unitRevenueCents, yuanToCents(item.extraCost)])
      : itemAmountCents(item, role?.pricePerDay ?? 0, config);
    const listRevenueCents = item.priceOverride != null ? yuanToCents(item.priceOverride) : catalogCents;
    const referenceRevenueCents = Math.max(catalogCents, listRevenueCents);
    // discountPct 是应付比例：100 = 原价，95 = 原价 × 0.95。
    const revenueCents = percentOfCents(listRevenueCents, item.discountPct ?? discountPct);
    const taxCategory = item.taxCategory;
    const taxCents = percentOfCents(revenueCents, taxCategoryRate(taxCategory, config));
    const surchargeCents = percentOfCents(revenueCents, taxCategorySurchargePct(taxCategory, config));
    const rebateCents = taxCategory === "software_license_13" ? percentOfCents(revenueCents, softwareRebatePct(config)) : 0;
    const marginCents = sumCents([revenueCents, -costCents, -surchargeCents, rebateCents]);
    const missingCostRate = item.kind === "supply"
      ? item.unitCost == null && yuanToCents(item.extraCost) <= 0
      : item.kind !== "hardware" && effortFactors(item, config).every(factor => factor > 0) && role?.costPerDay == null;
    const floorPct = taxCategoryFloorPct(taxCategory, config);
    const marginPct = revenueCents > 0 ? marginCents / revenueCents * 100 : 0;
    return {
      item,
      kindLabel: itemKindLabel(item),
      effortDays,
      cost: costCents / 100,
      revenue: revenueCents / 100,
      listRevenue: listRevenueCents / 100,
      listRevenueCents,
      referenceRevenueCents,
      revenueCents,
      costCents,
      taxCategory,
      missingCostRate,
      tax: taxCents / 100,
      taxCents,
      surcharge: surchargeCents / 100,
      surchargeCents,
      rebate: rebateCents / 100,
      rebateCents,
      margin: marginCents / 100,
      marginCents,
      marginPct,
      floorPct,
      belowFloor: !missingCostRate && revenueCents > 0 && marginPct < floorPct,
    };
  });
  const taxBreakdown: BuilderTaxBreakdownEntry[] = TAX_CATEGORIES.map(category => {
    const categoryLines = lines.filter(line => line.taxCategory === category);
    return {
      category,
      revenueCents: sumCents(categoryLines.map(line => line.revenueCents)),
      taxCents: sumCents(categoryLines.map(line => line.taxCents)),
      ratePct: taxCategoryRate(category, config),
      surchargeCents: sumCents(categoryLines.map(line => line.surchargeCents)),
      rebateCents: sumCents(categoryLines.map(line => line.rebateCents)),
    };
  });
  const bucketOf = (bucket: "software" | "hardware"): BuilderRedlineBucket => {
    const bucketLines = lines.filter(line => TAX_CATEGORY_META[line.taxCategory].redlineBucket === bucket);
    const revenueCents = sumCents(bucketLines.map(line => line.revenueCents));
    const costCents = sumCents(bucketLines.map(line => line.costCents));
    const surchargeCents = sumCents(bucketLines.map(line => line.surchargeCents));
    const rebateCents = sumCents(bucketLines.map(line => line.rebateCents));
    const grossProfitCents = sumCents([revenueCents, -costCents, -surchargeCents, rebateCents]);
    const knownCost = !bucketLines.some(line => line.missingCostRate);
    const floorPct = bucket === "hardware" ? config.hardwareMarginFloorPct : config.marginFloorPct;
    const marginPct = revenueCents > 0 && knownCost ? grossProfitCents / revenueCents * 100 : null;
    return {
      bucket,
      label: REDLINE_BUCKET_LABEL[bucket],
      revenueCents,
      taxCents: sumCents(bucketLines.map(line => line.taxCents)),
      surchargeCents,
      rebateCents,
      costCents,
      grossProfitCents,
      marginPct,
      floorPct,
      knownCost,
      belowFloor: marginPct != null && marginPct < floorPct,
    };
  };
  const buckets = { software: bucketOf("software"), hardware: bucketOf("hardware") };
  const revenueCents = sumCents(lines.map(line => line.revenueCents));
  const taxCents = sumCents(lines.map(line => line.taxCents));
  const surchargeCents = sumCents(lines.map(line => line.surchargeCents));
  const rebateCents = sumCents(lines.map(line => line.rebateCents));
  const listRevenueCents = sumCents(lines.map(line => line.listRevenueCents));
  const referenceRevenueCents = sumCents(lines.map(line => line.referenceRevenueCents));
  const listTaxCents = sumCents(TAX_CATEGORIES.map(category =>
    percentOfCents(sumCents(lines.filter(line => line.taxCategory === category).map(line => line.listRevenueCents)), taxCategoryRate(category, config))
  ));
  const listTotalCents = sumCents([listRevenueCents, listTaxCents]);
  const totalCents = sumCents([revenueCents, taxCents]);
  const costCents = sumCents(lines.map(line => line.costCents));
  const grossProfitCents = sumCents([revenueCents, -costCents, -surchargeCents, rebateCents]);
  const marginPct = revenueCents > 0 ? grossProfitCents / revenueCents * 100 : 0;
  const missingCostRates = lines.some(line => line.missingCostRate);
  const redlineBreaches = missingCostRates
    ? []
    : [buckets.software, buckets.hardware]
        .filter(bucket => bucket.belowFloor && bucket.marginPct != null)
        .map(bucket => ({ bucket: bucket.bucket, label: bucket.label, marginPct: bucket.marginPct!, floorPct: bucket.floorPct }));
  return {
    pricingVersion: BUILDER_PRICING_VERSION,
    lines,
    serviceRevenue: buckets.software.revenueCents / 100,
    hardwareRevenue: buckets.hardware.revenueCents / 100,
    netRevenue: revenueCents / 100,
    serviceTax: buckets.software.taxCents / 100,
    hardwareTax: buckets.hardware.taxCents / 100,
    totalTax: taxCents / 100,
    grandTotal: totalCents / 100,
    listGrandTotal: listTotalCents / 100,
    totalCost: costCents / 100,
    totalSurcharge: surchargeCents / 100,
    totalRebate: rebateCents / 100,
    grossProfit: grossProfitCents / 100,
    marginPct,
    belowFloor: redlineBreaches.length > 0,
    redlineBreaches,
    serviceFloorPct: config.marginFloorPct,
    hardwareFloorPct: config.hardwareMarginFloorPct,
    serviceMarginPct: buckets.software.marginPct,
    hardwareMarginPct: buckets.hardware.marginPct,
    buckets,
    taxBreakdown,
    missingCostRates,
    totals: {
      listRevenueCents, referenceRevenueCents,
      effectiveDiscountCents: sumCents([referenceRevenueCents, -revenueCents]),
      revenueCents,
      discountCents: sumCents([listRevenueCents, -revenueCents]),
      serviceTaxCents: buckets.software.taxCents,
      hardwareTaxCents: buckets.hardware.taxCents,
      taxCents, totalCents, costCents, surchargeCents, rebateCents, grossProfitCents,
    },
  };
}

/**
 * 目标含税一口价反向推算整单折扣率。
 * G_full = 100% 原价下的含税总价；discountPct = round(G_target / G_full × 1000) / 10。
 */
export function reverseDiscountPct(
  items: BuilderItem[],
  roles: BuilderRole[],
  targetTotal: number,
  config: BuilderTaxConfig = DEFAULT_TAX_CONFIG
): number | null {
  if (!Number.isFinite(targetTotal) || targetTotal < 0) return null;
  let targetCents: number;
  try { targetCents = yuanToCents(targetTotal); }
  catch { return null; }
  const totalAt = (tenths: number) => computeBuilderQuote(items, roles, tenths / 10, config).totals.totalCents;
  const min = totalAt(0);
  const max = totalAt(1000);
  // 行级折扣固定不变；不可达目标不能静默钳制成另一个价格。
  if (min === max || targetCents < min || targetCents > max) return null;
  let low = 0;
  let high = 1000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (totalAt(mid) < targetCents) low = mid + 1;
    else high = mid;
  }
  const previous = Math.max(0, low - 1);
  return (Math.abs(totalAt(previous) - targetCents) < Math.abs(totalAt(low) - targetCents) ? previous : low) / 10;
}

/** 按类别分组小计（用于表格分组展示）。 */
export function groupSubtotals(lines: BuilderLineResult[]): Array<{ kind: BuilderItemKind; label: string; revenue: number; cost: number; count: number }> {
  const groups = new Map<BuilderItemKind, { kind: BuilderItemKind; label: string; revenueCents: number; costCents: number; count: number }>();
  lines.forEach(line => {
    const key = line.item.kind;
    const group = groups.get(key) ?? { kind: key, label: KIND_LABEL[key], revenueCents: 0, costCents: 0, count: 0 };
    group.revenueCents = sumCents([group.revenueCents, line.revenueCents]);
    group.costCents = sumCents([group.costCents, line.costCents]);
    group.count += 1;
    groups.set(key, group);
  });
  return Array.from(groups.values()).map(group => ({
    kind: group.kind, label: group.label, count: group.count,
    revenue: group.revenueCents / 100,
    cost: group.costCents / 100,
  }));
}

// ── AI 对话式改单（Copilot）────────────────────────
// Copilot 把自然语言指令解析为结构化 mutation，前端在压入 undoStack 后应用。
// 解析可走 LLM；应用与计价始终确定性。

export const CopilotActionSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_discount"), value: z.number().min(0).max(100) }),
  z.object({ op: z.literal("set_item_days"), itemId: z.string(), days: z.number().min(0) }),
  z.object({ op: z.literal("set_item_factor"), itemId: z.string(), factor: z.number().min(0.1).max(5) }),
  z.object({ op: z.literal("set_item_headcount"), itemId: z.string(), headcount: z.number().int().min(0) }),
  z.object({ op: z.literal("set_item_months"), itemId: z.string(), months: z.number().min(0) }),
  z.object({ op: z.literal("set_item_role"), itemId: z.string(), roleId: z.string() }),
  z.object({ op: z.literal("set_item_tax"), itemId: z.string(), taxCategory: TaxCategorySchema }),
  z.object({ op: z.literal("set_item_name"), itemId: z.string(), name: z.string().min(1).max(200) }),
  z.object({ op: z.literal("set_item_note"), itemId: z.string(), value: z.string().trim().max(400) }),
  z.object({ op: z.literal("set_item_price_override"), itemId: z.string(), value: z.number().min(0).max(100_000_000).nullable() }),
  z.object({ op: z.literal("add_item"), item: BuilderItemSchema }),
  z.object({ op: z.literal("remove_item"), itemId: z.string() }),
  z.object({ op: z.literal("duplicate_item"), itemId: z.string() }),
]);
export type CopilotAction = z.infer<typeof CopilotActionSchema>;

/** FDE 报价助手的使用场景：工作台（新建）、修订弹窗、报价详情（只读答疑）。 */
export const FdeAssistantStageSchema = z.enum(["builder", "revise", "detail"]);
export type FdeAssistantStage = z.infer<typeof FdeAssistantStageSchema>;

/**
 * FDE 报价助手的 grounded 上下文：详情页等只读场景把既有查询里的数字带过去，
 * 助手只能引用这里的数字作答（金额一律整数分；毛利缺失时明确「待补全」，不估计）。
 */
export const FdeAssistantContextSchema = z.object({
  quoteNo: z.string().max(100).optional(),
  title: z.string().max(300).optional(),
  customerName: z.string().max(300).optional(),
  status: z.string().max(40).optional(),
  statusLabel: z.string().max(100).optional(),
  totalCents: z.number().int().optional(),
  subtotalCents: z.number().int().optional(),
  taxCents: z.number().int().optional(),
  discountCents: z.number().int().optional(),
  manualDiscountCents: z.number().int().optional(),
  marginCents: z.number().int().nullable().optional(),
  marginPercent: z.number().nullable().optional(),
  costUnknown: z.boolean().optional(),
  belowRedline: z.boolean().optional(),
  redlineBreaches: z.array(z.string().max(20)).max(10).optional(),
  softwareFloorPct: z.number().optional(),
  hardwareFloorPct: z.number().optional(),
  currentRevisionNo: z.number().int().optional(),
  latestRevisionNo: z.number().int().optional(),
  revisionCount: z.number().int().optional(),
  changeNote: z.string().max(2000).optional(),
  approvalRequired: z.boolean().optional(),
  approvalReasons: z.array(z.string().max(60)).max(10).optional(),
  exportBlockReason: z.string().max(2000).optional(),
});
export type FdeAssistantContext = z.infer<typeof FdeAssistantContextSchema>;

export const CopilotParseResultSchema = z.object({
  /** edit=改单提案（actions 非空）；consult=纯答疑（actions 必须为空）。 */
  intent: z.enum(["edit", "consult"]).default("edit"),
  actions: z.array(CopilotActionSchema).max(20),
  reply: z.string().trim().max(1200),
  warnings: z.array(z.string().trim().max(200)).max(10).default([]),
});
export type CopilotParseResult = z.infer<typeof CopilotParseResultSchema>;

/** 把一组 mutation 确定性地应用到条目与折扣上（前端与测试共用）。 */
export function applyCopilotActions(
  items: BuilderItem[],
  discountPct: number,
  actions: CopilotAction[]
): { items: BuilderItem[]; discountPct: number } {
  let nextItems = items.map(entry => ({ ...entry }));
  let nextDiscount = discountPct;

  actions.forEach(action => {
    switch (action.op) {
      case "set_discount":
        nextDiscount = action.value;
        break;
      case "add_item":
        nextItems = [...nextItems, { ...action.item }];
        break;
      case "remove_item":
        nextItems = nextItems.filter(entry => entry.id !== action.itemId);
        break;
      case "duplicate_item": {
        const source = nextItems.find(entry => entry.id === action.itemId);
        if (source) {
          nextItems = [...nextItems, { ...source, id: copiedBuilderItemId(source.id, nextItems) }];
        }
        break;
      }
      case "set_item_days":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, days: action.days } : entry));
        break;
      case "set_item_factor":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, factor: action.factor } : entry));
        break;
      case "set_item_headcount":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, headcount: action.headcount } : entry));
        break;
      case "set_item_months":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, months: action.months } : entry));
        break;
      case "set_item_role":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, roleId: action.roleId } : entry));
        break;
      case "set_item_tax":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, taxCategory: action.taxCategory } : entry));
        break;
      case "set_item_name":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, name: action.name } : entry));
        break;
      case "set_item_note":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, note: action.value } : entry));
        break;
      case "set_item_price_override":
        nextItems = nextItems.map(entry => (entry.id === action.itemId ? { ...entry, priceOverride: action.value } : entry));
        break;
    }
  });

  return { items: nextItems, discountPct: nextDiscount };
}
// 套餐是条目模板，roleId 留空由调用方按当前费率表填默认角色。

export type BundleItem = Omit<BuilderItem, "id">;
export type Bundle = {
  key: string;
  label: string;
  items: BundleItem[];
};

const bundle = (name: string, taxCategory: TaxCategory, days: number, factor: number, note: string): BundleItem => ({
  kind: "custom",
  name,
  note,
  roleId: "",
  taxCategory,
  days,
  factor,
  headcount: 0,
  months: 0,
  extraCost: 0,
  discountPct: null,
});

export const BUNDLES: Record<string, Bundle> = {
  poc: {
    key: "poc",
    label: "大模型 POC 极速验证包",
    items: [
      bundle("需求梳理与 POC 方案设计", "service_6", 3, 1.0, "明确验证目标、数据与算力边界"),
      bundle("大模型推理快速部署与效果验证", "service_6", 5, 1.2, "模型部署、接口联调与效果基线评测"),
      bundle("POC 结果复盘与生产化建议", "service_6", 2, 1.0, "输出评测报告与上生产路径建议"),
    ],
  },
  prod: {
    key: "prod",
    label: "私有化生产级全套交付包",
    items: [
      bundle("生产架构设计与容量规划", "service_6", 4, 1.2, "高可用架构、扩容与容灾方案"),
      bundle("私有化部署与性能调优", "service_6", 10, 1.2, "多卡并发压测、延迟与吞吐调优"),
      bundle("高可用容灾与安全加固", "service_6", 4, 1.0, "容灾演练、等保与安全加固"),
      bundle("上线护航与运维交接", "service_6", 3, 1.0, "上线护航、运维文档与交接"),
    ],
  },
  enablement: {
    key: "enablement",
    label: "企业赋能培训 + 驻场护航包",
    items: [
      {
        kind: "training",
        name: "大模型工程化实战内训",
        note: "线下内训，含实验环境与课件",
        roleId: "",
        taxCategory: "service_6",
        days: 2,
        factor: 1.5,
        headcount: 0,
        months: 0,
        extraCost: 0,
        discountPct: null,
      },
      {
        kind: "outsourcing",
        name: "应用落地驻场护航",
        note: "现场联调与日常护航，按人月折算",
        roleId: "",
        taxCategory: "service_6",
        days: 0,
        factor: 1,
        headcount: 1,
        months: 2,
        extraCost: 0,
        discountPct: null,
      },
    ],
  },
};

/** 把套餐实例化为可编辑条目（补 id 与默认角色）。 */
export function instantiateBundle(bundleKey: string, defaultRoleId: string): BuilderItem[] {
  const template = BUNDLES[bundleKey];
  if (!template) return [];
  return template.items.map((item, index) => ({
    ...item,
    id: `${bundleKey}-${Date.now()}-${index}`,
    roleId: item.roleId || defaultRoleId,
  }));
}

// ── AI 保毛利智能调价（方案 A/B/C）────────────────────
// 三方案均为确定性推导，不依赖模型；前端可直接展示对比卡片。

export type OptimizePlan = {
  key: "A" | "B" | "C";
  title: string;
  description: string;
  /** 调整后的条目（供一键应用） */
  items: BuilderItem[];
  /** 建议整单折扣（%），null 表示不变 */
  discountPct: number | null;
  /** 该方案的含税总价（元） */
  grandTotal: number;
  /** 该方案的综合毛利率（%） */
  marginPct: number;
  /** 是否满足毛利红线 */
  meetsFloor: boolean;
};

/**
 * 生成保毛利三方案：
 * - A 人员梯队下沉：把高单价角色替换为同角色低配（此处按价目表把角色降为最低单价角色），保持折扣不变。
 * - B 标准化复用裁剪：按 factor 收敛到 1.0（去掉过度定制系数），保持折扣不变。
 * - C 红线极限折扣：保持条目不变，把整单折扣压到刚好满足毛利红线的最大折扣。
 */
export function generateOptimizePlans(
  items: BuilderItem[],
  roles: BuilderRole[],
  discountPct: number,
  config: BuilderTaxConfig = DEFAULT_TAX_CONFIG
): OptimizePlan[] {
  const plans: OptimizePlan[] = [];
  const cheapestRole = roles.slice().sort((a, b) => a.pricePerDay - b.pricePerDay)[0];

  // 方案 A：人员梯队下沉（高单价角色 → 最低单价角色）
  if (cheapestRole) {
    const downgraded = items.map(entry =>
      roles.find(role => role.id === entry.roleId && role.pricePerDay > cheapestRole.pricePerDay)
        ? { ...entry, roleId: cheapestRole.id }
        : entry
    );
    const summary = computeBuilderQuote(downgraded, roles, discountPct, config);
    plans.push({
      key: "A",
      title: "人员梯队下沉",
      description: "将高单价专家角色替换为低配角色执行，降低内部成本与对外单价，保住毛利红线。",
      items: downgraded,
      discountPct: null,
      grandTotal: summary.grandTotal,
      marginPct: summary.marginPct,
      meetsFloor: !summary.belowFloor && !summary.missingCostRates,
    });
  }

  // 方案 B：标准化复用裁剪（系数收敛到 1.0）
  const standardized = items.map(entry =>
    entry.factor > 1 ? { ...entry, factor: 1 } : entry
  );
  if (standardized.some((entry, index) => entry.factor !== items[index].factor)) {
    const summary = computeBuilderQuote(standardized, roles, discountPct, config);
    plans.push({
      key: "B",
      title: "标准化复用裁剪",
      description: "收敛过度定制的复杂度/备课系数到标准值，用标准化模块复用降低人天，保住毛利。",
      items: standardized,
      discountPct: null,
      grandTotal: summary.grandTotal,
      marginPct: summary.marginPct,
      meetsFloor: !summary.belowFloor && !summary.missingCostRates,
    });
  }

  // 应付比例只可向上调整以恢复毛利；已满足时保留原值与精度。
  const current = computeBuilderQuote(items, roles, discountPct, config);
  let payable = discountPct;
  if (current.belowFloor && !current.missingCostRates) {
    let low = Math.ceil(discountPct * 10);
    let high = 1000;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (computeBuilderQuote(items, roles, mid / 10, config).belowFloor) low = mid + 1;
      else high = mid;
    }
    payable = low / 10;
  }
  const floorSummary = computeBuilderQuote(items, roles, payable, config);
  const meetsFloor = !floorSummary.belowFloor && !floorSummary.missingCostRates;
  plans.push({
    key: "C",
    title: "红线极限折扣",
    description: meetsFloor
      ? `保持交付范围不变，应付比例 ${payable.toFixed(1)}%，满足 ${config.marginFloorPct}%/${config.hardwareMarginFloorPct}% 软硬件毛利红线。`
      : "当前条目即使恢复原价也无法确认满足毛利红线，请调整成本或交付范围。",
    items,
    discountPct: payable,
    grandTotal: floorSummary.grandTotal,
    marginPct: floorSummary.marginPct,
    meetsFloor,
  });

  return plans;
}

// ── Builder → 正式项目报价 ─────────────────────
// mixedItems/mixedConfig 是完整计价快照；phases 只保留展示结构。
// 旧项目配置没有 mixedItems，继续使用原有人天/费用计价路径。
export type ProjectQuoteConfigLike = {
  mode: "project";
  estimateId?: string;
  phases: Array<{
    key: string;
    name: string;
    description?: string;
    lines: Array<{ roleKey: string; days: number; note?: string }>;
  }>;
  expenses: Array<{ key: string; quantity: number }>;
  taxMode: "inclusive" | "exclusive";
  manualDiscountPercent: number;
  mixedItems: BuilderItem[];
  mixedConfig: BuilderTaxConfig;
};

export function builderItemsToProjectConfig(
  items: BuilderItem[],
  discountPct: number,
  config: BuilderTaxConfig = DEFAULT_TAX_CONFIG
): ProjectQuoteConfigLike {
  const snapshot = BuilderItemsSchema.parse(items);
  if (snapshot.length === 0) throw new Error("请至少添加一个报价条目");
  const payable = z.number().min(0).max(100).parse(discountPct);
  const policy = BuilderTaxConfigSchema.parse(config);
  return {
    mode: "project",
    phases: snapshot.map(entry => ({
      key: entry.id,
      name: entry.name,
      description: entry.note,
      lines: entry.kind === "hardware" || !entry.roleId ? [] : [{ roleKey: entry.roleId, days: itemEffortDays(entry, policy), note: entry.note }],
    })),
    expenses: [],
    taxMode: "exclusive",
    manualDiscountPercent: decimalSum(100, -payable),
    mixedItems: snapshot,
    mixedConfig: policy,
  };
}

/** 价目表条目：与 contracts/quote 的 PriceBookCatalogEntry 结构对齐，避免契约文件循环依赖。 */
export type BuilderCatalogEntry = {
  key: string;
  name: string;
  description?: string;
  category: BuilderCatalogCategory;
  unit: BuilderUnit;
  /** 对外未税单价（元/单位） */
  listPrice: number;
  /** 内部成本单价（元/单位）；缺省表示成本待补全 */
  costPrice?: number;
  taxCategory: TaxCategory;
  /** 人力条目关联的价目表角色 key */
  laborRoleKey?: string;
};

/** 插入明细时的标题与说明：保留价目表口径，方便客户侧解释金额来源。 */
function catalogNote(entry: BuilderCatalogEntry): string {
  const unit = BUILDER_UNIT_LABEL[entry.unit];
  const price = `${entry.listPrice.toLocaleString("zh-CN")} ${unit.label}`;
  return (`价目表口径：${price}${entry.description ? `；${entry.description}` : ""}`).slice(0, 400);
}

/**
 * 把一条标准价目表实例化为可编辑明细。
 * - 人力条目：按人天（人月按 20 天折算）× 角色单价，成本与报价都取当前价目表，不另存价格
 * - 硬件/云/软件/差旅条目：按量计费（数量默认 1），单价与成本单价来自价目表
 */
export function instantiateCatalogEntry(
  entry: BuilderCatalogEntry,
  defaultRoleId: string,
  config: BuilderTaxConfig = DEFAULT_TAX_CONFIG
): BuilderItem {
  const id = `cat-${entry.key}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 80);
  if (entry.category === "labor") {
    return {
      id,
      kind: "custom",
      name: entry.name,
      note: catalogNote(entry),
      roleId: entry.laborRoleKey ?? defaultRoleId,
      taxCategory: entry.taxCategory,
      days: entry.unit === "per_person_month" ? config.daysPerMonth : 1,
      factor: 1,
      headcount: 0,
      months: 0,
      extraCost: 0,
      discountPct: null,
      priceOverride: null,
      catalogKey: entry.key,
      catalogCategory: entry.category,
    };
  }
  return {
    id,
    kind: entry.category === "hardware" ? "hardware" : "supply",
    name: entry.name,
    note: catalogNote(entry),
    roleId: "",
    taxCategory: entry.taxCategory,
    days: 0,
    factor: 1,
    headcount: 0,
    months: 0,
    extraCost: 0,
    discountPct: null,
    priceOverride: null,
    quantity: 1,
    unit: entry.unit,
    unitPrice: entry.listPrice,
    unitCost: entry.costPrice ?? null,
    catalogKey: entry.key,
    catalogCategory: entry.category,
  };
}

/** 可预测且无副作用的复制 id，供 reducer 和 Copilot 共用。 */
export function copiedBuilderItemId(id: string, items: BuilderItem[]): string {
  const ids = new Set(items.map(item => item.id));
  for (let index = 1; ; index += 1) {
    const suffix = `-copy-${index}`;
    const candidate = `${id.slice(0, 80 - suffix.length)}${suffix}`;
    if (!ids.has(candidate)) return candidate;
  }
}
