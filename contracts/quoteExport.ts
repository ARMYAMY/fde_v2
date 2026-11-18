import type { QuoteBreakdown, QuoteLine } from "./quote";
import { BUILDER_UNIT_LABEL, itemKindLabel, taxCategoryRate, type BuilderItem, type BuilderTaxConfig, type TaxCategory } from "./builder";
import { formatCentsDecimal, sumCents, percentOfCents } from "./money";

export type PresentationMode = "value_pack" | "man_day";
export type ClientQuoteLine = QuoteLine & { workload: string };

/** 采用允许字段投影，禁止内部说明及未来新增的私有字段进入客户结果。 */
function clientLine(line: QuoteLine, workload: string, explanation = line.explanation): ClientQuoteLine {
  return {
    key: line.key, label: line.label, category: line.category,
    quantity: line.quantity, unitPrice: line.unitPrice, amountCents: line.amountCents,
    informational: line.informational, explanation, ruleRef: "", workload,
    ...(line.sourceItemId ? { sourceItemId: line.sourceItemId } : {}),
  };
}

function mixedClientExplanation(item: BuilderItem, line: QuoteLine): string {
  // 对历史快照同样重建；旧 explanation 曾混入采购金额，不能继续透传。
  const workload = item.kind === "hardware" || item.kind === "supply"
    ? `${line.quantity} ${item.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项"}（${line.quantity > 1 ? "按量计费" : "单价 " + (line.unitPrice != null ? formatCentsDecimal(Math.round(line.unitPrice * 100)) : "—") + " 元"}）`
    : `有效工作量 ${line.quantity} 人天`;
  return `${itemKindLabel(item)}；${workload}；对外未税小计 ${formatCentsDecimal(line.amountCents)} 元${item.note ? `；${item.note}` : ""}`.slice(0, 500);
}

/** 屏幕、打印、CSV 与摘要共用同一份客户明细；隐藏工时不删除收入。 */
export function clientQuoteLines(breakdown: QuoteBreakdown, mode: PresentationMode): ClientQuoteLine[] {
  const mixedItems = breakdown.config.mode === "project" ? breakdown.config.mixedItems ?? [] : [];
  const sourceItem = (line: QuoteLine) => line.category === "tax" ? undefined : mixedItems.find(item => item.id === (line.sourceItemId ?? line.key.replace(/^mixed-/, "")));
  if (mode === "man_day") {
    return breakdown.lines.map(line => {
      const item = sourceItem(line);
      const workload = item?.kind === "outsourcing"
        ? `${item.headcount} 人 × ${item.months} 月（${line.quantity} 人天）`
        : item?.kind === "hardware" || item?.kind === "supply"
          ? `${line.quantity.toLocaleString("zh-CN")} ${item?.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项"}`
          : `${line.quantity.toLocaleString("zh-CN")}${line.category === "labor" ? " 人天" : ""}`;
      return clientLine(line, workload, item ? mixedClientExplanation(item, line) : line.explanation);
    });
  }

  const grouped = new Map<string, ClientQuoteLine>();
  const result: ClientQuoteLine[] = [];
  for (const line of breakdown.lines) {
    const item = sourceItem(line);
    if (item) {
      result.push({
        ...clientLine(line, item.kind === "outsourcing" ? `${item.headcount} 名工程师 × ${item.months} 个月服务`
          : item.kind === "training" ? `${item.days} 天内训课包`
            : item.kind === "hardware" || item.kind === "supply"
              ? `${line.quantity} ${item.unit ? BUILDER_UNIT_LABEL[item.unit].short : "项"}`
              : "1 套交付模块", item.note),
        label: item.name, quantity: 1, unitPrice: line.amountCents / 100,
      });
      continue;
    }
    if (line.category !== "labor") {
      result.push(clientLine(line, "1 项"));
      continue;
    }
    const match = /^labor-(\d+)-\d+$/.exec(line.key);
    const phase = breakdown.config.mode === "project" && match
      ? breakdown.config.phases[Number(match[1])]
      : undefined;
    const key = phase ? `module-${match![1]}-${phase.key}` : `module-${line.key}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.amountCents = sumCents([existing.amountCents, line.amountCents]);
      existing.unitPrice = existing.amountCents / 100;
      continue;
    }
    const module: ClientQuoteLine = {
      ...clientLine(line, "1 套交付模块", phase?.description ?? "按约定交付范围验收"),
      key,
      label: phase?.name ?? line.label.split(" / ")[0].replace(/[（(][^）)]*人天[^）)]*[）)]/g, "").trim(),
      quantity: 1,
      unitPrice: line.amountCents / 100,
    };
    grouped.set(key, module);
    result.push(module);
  }
  return result;
}

const CONTROL_LEADING_RE = new RegExp(
  "[" + String.fromCharCode(0) + "-" + String.fromCharCode(32) + String.fromCharCode(127) + "-" + String.fromCharCode(159) + "]*[=+@-]"
);

function csvEscape(value: string): string {
  // Excel 会把 =、+、-、@ 起始的用户文本当公式；数值金额单独允许负数。
  const text = CONTROL_LEADING_RE.test(value) && !/^-\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows: string[][]): string {
  return rows.map(row => row.map(csvEscape).join(",")).join("\r\n");
}

/** 客户版包含所有计价金额，且不含内部成本、毛利和审批提醒。 */
export function buildClientCsv(breakdown: QuoteBreakdown, mode: PresentationMode): string {
  const rows = [["序号", "服务内容", "交付说明", mode === "man_day" ? "计价工作量" : "计价单位", "小计金额(元)"]];
  clientQuoteLines(breakdown, mode).filter(line => !line.informational).forEach((line, index) => {
    rows.push([String(index + 1), line.label, line.explanation, line.workload, formatCentsDecimal(line.amountCents)]);
  });
  rows.push(["", "", "", "其中税额", formatCentsDecimal(breakdown.totals.taxCents)]);
  rows.push(["", "", "", "含税总价", formatCentsDecimal(breakdown.totals.totalCents)]);
  return toCsv(rows);
}

export function buildInternalCsv(breakdown: QuoteBreakdown): string {
  const rows = [["序号", "行项目", "类别", "数量", "金额(元)", "计价依据"]];
  breakdown.lines.filter(line => !line.informational).forEach((line, index) => {
    rows.push([String(index + 1), line.label, line.category, String(line.quantity), formatCentsDecimal(line.amountCents), line.internalExplanation ?? line.explanation]);
  });
  const summary = breakdown.projectSummary;
  if (summary) {
    // 旧快照没有结构化标记时，沿用其明确的缺成本警告，不能反推成零成本。
    const unknown = summary.missingCostRates || breakdown.flags.costUnknown || summary.marginCents === null || summary.marginPercent === null
      || breakdown.warnings.some(warning => warning.includes("未配置内部成本单价"));
    rows.push([]);
    rows.push(["内部测算", "", "", "", "", ""]);
    for (const [label, cents] of [
      ["人力报价", summary.laborCents], ["费用项", summary.expenseCents],
      ["管理费与预备金", summary.overheadCents], ["内部成本", summary.internalCostCents],
    ] as const) {
      rows.push(["", label, "", "", label === "内部成本" && unknown ? "待补全" : formatCentsDecimal(cents), label === "内部成本" && unknown ? `已知部分 ${formatCentsDecimal(cents)} 元` : ""]);
    }
    rows.push(unknown
      ? ["", "预计毛利", "", "", "待补全", "成本未知，无法判定"]
      : ["", "预计毛利", "", "", formatCentsDecimal(summary.marginCents!), `${summary.marginPercent!.toFixed(1)}%${summary.belowMarginFloor ? "（低于红线）" : "（达标）"}`]);
  }
  rows.push(["", "含税总价", "", "", formatCentsDecimal(breakdown.totals.totalCents), ""]);
  return toCsv(rows);
}

export function buildQuoteSummary(title: string, customerName: string, quoteNo: string, breakdown: QuoteBreakdown, mode: PresentationMode): string {
  return [
    `【报价摘要】${title}`, `客户：${customerName}  报价单号：${quoteNo}`, "",
    mode === "value_pack" ? "按产品模块/价值一口价呈现：" : "按标准人天/工时明细呈现：",
    ...clientQuoteLines(breakdown, mode).filter(line => !line.informational)
      .map(line => `· ${line.label}（${line.workload}）：${formatCentsDecimal(line.amountCents)} 元`),
    "", `含税总价：${formatCentsDecimal(breakdown.totals.totalCents)} 元（价目表 v${breakdown.priceBookVersion}）`,
  ].join("\n");
}

/* ---------------------------------------------------------------------------------------------
 * 采购订单口径（服务销售合同附件一）：与报价单同一份 breakdown，只换展示口径。
 * 分组规则（自动，不新增录入字段）：
 * - hardware / supply（按量计费）→ 年度订阅类；名称或交付说明含「运维/维保」→ 产品运维，「增值/加值」→ 增值服务；
 * - custom / training / outsourcing（按人天）→ 定制化服务；
 * - 税率逐行回查价目表条目的税目（mixedItems → taxCategory → taxCategoryRate），不硬编码。
 * ------------------------------------------------------------------------------------------- */

export type PurchaseOrderGroup = "annual" | "custom";

export type PurchaseOrderLineData = {
  key: string;
  group: PurchaseOrderGroup;
  /** 硬件产品 / 云与 Token / 软件与差旅 / 产品运维 / 增值服务 / 定制化服务。 */
  productType: string;
  label: string;
  /** 数量（按量行的台/套/年包数量，或人天）。 */
  quantity: number;
  unitText: string;
  /** 折后未税单价（分），= 行金额 / 数量。 */
  unitPriceCents: number;
  /** 折后未税总价（分）。 */
  amountCents: number;
  /** 行税额（分）：amountCents × 税目税率。 */
  taxCents: number;
  ratePct: number;
  rateLabel: string;
  remark: string;
};

const PO_TAX_RATE_LABEL: Record<TaxCategory, string> = {
  service_6: "6%",
  hardware_13: "13%",
  software_license_13: "13%",
  tech_dev_0: "免税 0%",
};

const PO_PRODUCT_TYPE_ORDER = ["硬件产品", "云与 Token", "软件与差旅", "产品与服务", "产品运维", "增值服务", "定制化服务"];

function poMixedItems(breakdown: QuoteBreakdown): BuilderItem[] {
  return breakdown.config.mode === "project" ? breakdown.config.mixedItems ?? [] : [];
}

function poTaxConfig(breakdown: QuoteBreakdown): BuilderTaxConfig | undefined {
  return breakdown.config.mode === "project" ? breakdown.config.mixedConfig : undefined;
}

function poSourceItem(breakdown: QuoteBreakdown, line: QuoteLine): BuilderItem | undefined {
  const items = poMixedItems(breakdown);
  return items.find(item => item.id === line.sourceItemId)
    ?? items.find(item => `mixed-${item.id}` === line.key);
}

function poSpecialServiceType(item: BuilderItem): string | null {
  const text = `${item.name} ${item.note}`;
  if (/运维|维保/.test(text)) return "产品运维";
  // 「增值税」不是增值服务：只认「增值（服务/包/功能）」或「加值」。
  if (/增值(?!税)|加值/.test(text)) return "增值服务";
  return null;
}

function poProductType(line: QuoteLine, item: BuilderItem | undefined): { group: PurchaseOrderGroup; productType: string } {
  if (!item) {
    return line.category === "labor"
      ? { group: "custom", productType: "定制化服务" }
      : { group: "annual", productType: "产品与服务" };
  }
  if (item.kind === "hardware") return { group: "annual", productType: "硬件产品" };
  if (item.kind === "supply") {
    const special = poSpecialServiceType(item);
    if (special) return { group: "annual", productType: special };
    if (item.catalogCategory === "cloud") return { group: "annual", productType: "云与 Token" };
    if (item.catalogCategory === "software_expense") return { group: "annual", productType: "软件与差旅" };
    return { group: "annual", productType: "产品与服务" };
  }
  return { group: "custom", productType: "定制化服务" };
}

function poLineTax(breakdown: QuoteBreakdown, item: BuilderItem | undefined): { pct: number; label: string } {
  const config = poTaxConfig(breakdown);
  if (!item || !config) {
    const pct = config?.serviceTaxPct ?? 6;
    return { pct, label: pct === 0 ? "免税 0%" : `${pct}%` };
  }
  return { pct: taxCategoryRate(item.taxCategory, config), label: PO_TAX_RATE_LABEL[item.taxCategory] };
}

/** 采购订单明细行：年度订阅类（含运维/增值）在前、定制化人天在后，各段内保持报价顺序。 */
export function purchaseOrderLines(breakdown: QuoteBreakdown): PurchaseOrderLineData[] {
  const rows = breakdown.lines
    .filter(line => line.category !== "tax" && !line.informational && line.amountCents !== 0)
    .map(line => {
      const item = poSourceItem(breakdown, line);
      const { group, productType } = poProductType(line, item);
      const tax = poLineTax(breakdown, item);
      const quantity = line.quantity > 0 ? line.quantity : 1;
      return {
        key: line.key,
        group,
        productType,
        label: line.label,
        quantity,
        unitText: item?.unit ? BUILDER_UNIT_LABEL[item.unit].short : line.category === "labor" ? "人天" : "项",
        unitPriceCents: Math.round(line.amountCents / quantity),
        amountCents: line.amountCents,
        taxCents: percentOfCents(line.amountCents, tax.pct),
        ratePct: tax.pct,
        rateLabel: tax.label,
        remark: (item?.note ?? "").slice(0, 400),
      };
    });
  const annual = rows.filter(row => row.group === "annual")
    .sort((a, b) => PO_PRODUCT_TYPE_ORDER.indexOf(a.productType) - PO_PRODUCT_TYPE_ORDER.indexOf(b.productType));
  return [...annual, ...rows.filter(row => row.group === "custom")];
}

export type PurchaseOrderTotalsData = {
  taxRateText: string;
  excludingTaxCents: number;
  taxCents: number;
  includingTaxCents: number;
};

export function purchaseOrderTotals(rows: PurchaseOrderLineData[]): PurchaseOrderTotalsData {
  const excludingTaxCents = sumCents(rows.map(row => row.amountCents));
  const taxCents = sumCents(rows.map(row => row.taxCents));
  const labels = Array.from(new Set(rows.map(row => row.rateLabel)));
  return {
    taxRateText: labels.length ? labels.join(" / ") : "以采购订单约定为准",
    excludingTaxCents,
    taxCents,
    includingTaxCents: excludingTaxCents + taxCents,
  };
}
