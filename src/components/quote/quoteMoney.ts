/**
 * 客户报价单金额的展示口径（只做展示层，不参与任何计价）。
 *
 * 规则：¥ + 千分位 + 固定两位小数。
 * 报价单上曾出现 `¥177,062.4`、`¥10,022.4` 这类被截断的一位小数，
 * 对客户来说读起来像少了一位，因此本页统一补齐两位小数（`¥177,062.40`）。
 * 负数（折扣行等）把负号提到货币符号前，写成 `-¥1,234.56`。
 * 计价与审批规则仍在服务端，这里不改任何金额。
 */
export function formatQuoteMoney(cents: number): string {
  if (!Number.isFinite(cents)) return "—";
  const value = Math.round(cents);
  const [whole, fraction] = (Math.abs(value) / 100).toFixed(2).split(".");
  return `${value < 0 ? "-" : ""}¥${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/** 百分数（税率等）最多两位小数，去掉无意义的尾随零：6% / 13% / 6.5%。 */
export function formatPercentValue(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${Number(value.toFixed(2))}%`;
}
