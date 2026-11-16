import type { QuoteLine } from "@contracts/quote";

/** 报价行分类的对外中文名；屏幕、单据与导出统一使用。 */
export const QUOTE_LINE_CATEGORY_LABELS: Record<QuoteLine["category"], string> = {
  base: "基础包",
  overage: "超出用量",
  addon: "增值服务",
  labor: "人力",
  expense: "费用",
  overhead: "项目管理费",
  contingency: "风险预备金",
  term_discount: "订阅期折扣",
  volume_discount: "阶梯折扣",
  manual_discount: "人工折扣",
  tax: "税",
};
