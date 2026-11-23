import type { QuoteStatus } from "@contracts/quote";
import { formatCentsDecimal } from "@contracts/money";

export function formatCents(cents: number): string {
  const rounded = Math.round(cents);
  if (!Number.isSafeInteger(rounded)) return "—";
  const [whole, fraction] = formatCentsDecimal(rounded).split(".");
  const decimal = fraction.replace(/0+$/, "");
  return `¥${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${decimal ? `.${decimal}` : ""}`;
}

export function formatDateTime(
  value: Date | string | number | null | undefined
): string {
  if (value == null || value === "") return "-";
  const date =
    typeof value === "number"
      ? new Date(value < 10_000_000_000 ? value * 1000 : value)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 单据类日期：中文年月日，不带时分。 */
export function formatDocDate(
  value: Date | string | number | null | undefined
): string {
  if (value == null || value === "") return "-";
  const date =
    typeof value === "number"
      ? new Date(value < 10_000_000_000 ? value * 1000 : value)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${date.getFullYear()} 年 ${String(date.getMonth() + 1).padStart(2, "0")} 月 ${String(date.getDate()).padStart(2, "0")} 日`;
}

export const quoteStatusClass: Record<QuoteStatus, string> = {  draft: "bg-slate-100 text-slate-600",
  pending_approval: "bg-amber-50 text-amber-700",
  approved: "bg-zinc-100 text-zinc-700",
  sent: "bg-blue-50 text-blue-700",
  accepted: "bg-emerald-50 text-emerald-700",
  rejected: "bg-red-50 text-red-700",
  expired: "bg-slate-100 text-slate-500",
  archived: "bg-slate-100 text-slate-400",
};

export const quoteEventLabel: Record<string, string> = {
  created: "创建",
  revised: "修订",
  status_changed: "状态变更",
  exported: "导出",
  calculated: "试算",
  noted: "备注",
  presentation_updated: "演示模式更新",
  meta_updated: "基础信息更新",
  duplicated_from: "复制创建",
};

/** 历史版本沿用旧默认名；仅展示时统一为团队标准名。 */
export function displayPriceBookName(name: string) {
  return name === "记忆AI 标准价目表" ? "FDE 标准价目表" : name;
}

export function quoteStalenessFor(status: string, last: string | Date | null): { days: number; message: string } | null {
  const reference = last ? new Date(last) : null;
  if (!reference) return null;
  const days = Math.max(0, Math.floor((Date.now() - reference.getTime()) / 86_400_000));
  if (status === "sent" && days >= 7) return { days, message: `已发客户 ${days} 天没动静，跟一下？` };
  if (status === "draft" && days >= 14) return { days, message: `草稿放了 ${days} 天，还没发出去` };
  if (status === "rejected" && days >= 7) return { days, message: `丢单 ${days} 天未归档` };
  if (status === "expired" && days >= 7) return { days, message: `已过期 ${days} 天，可以归档了` };
  return null;
}
