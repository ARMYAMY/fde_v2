import * as XLSX from "xlsx";
import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { clientQuoteLines, type PresentationMode } from "@contracts/quoteExport";
import { formatCentsInChinese } from "@contracts/money";
import { QUOTE_LINE_CATEGORY_LABELS } from "./labels";
import { DEFAULT_SHEET_COMPANY } from "./QuoteSheetDocument";

/**
 * 报价单多格式导出：xlsx（可再计算）、PNG 封面、HTML 自包含。
 * 金额与页内一致：所有数字来自 breakdownJson（服务端权威计算），前端不自造算法。
 */

type ExportQuote = {
  quoteNo: string;
  title: string;
  customerName: string;
  ownerName?: string | null;
  createdAt?: unknown;
};

type ExportCompany = { fullName: string; website?: string };

function yuan(cents: number): number {
  return cents / 100;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function docDate(createdAt: unknown): string {
  if (!createdAt) return "";
  const date = new Date(createdAt as string | number | Date);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Excel xlsx：抬头信息 + 明细 + 小计/折扣/税/合计 + 大写。金额为真实数值，可再计算。 */
export function buildQuoteWorkbook(
  quote: ExportQuote,
  breakdown: QuoteBreakdown,
  presentation: QuotePresentation | null,
  mode: PresentationMode,
  company: ExportCompany = { fullName: DEFAULT_SHEET_COMPANY.fullName }
): XLSX.WorkBook {
  const lines = clientQuoteLines(breakdown, mode);
  const totals = breakdown.totals;
  const isProject = breakdown.config.mode === "project";
  const wb = XLSX.utils.book_new();

  // 抬头对齐真实报价单口径：From/To 双栏、销售代表、联系方式与邮箱全量进 meta。
  const meta: (string | number)[][] = [
    ["报价单", ""],
    ["报价单号", quote.quoteNo],
    ["项目名称", quote.title],
    ["To 单位名称", quote.customerName],
    ["From", company.fullName],
    ["销售代表", quote.ownerName ?? ""],
    ["出具日期", docDate(quote.createdAt)],
  ];
  if (presentation?.validUntil) meta.push(["报价有效期至", presentation.validUntil]);
  if (presentation?.contactName) meta.push(["联系人", presentation.contactName]);
  if (presentation?.contactPhone) meta.push(["联系方式", presentation.contactPhone]);
  if (presentation?.contactEmail) meta.push(["联系人邮箱", presentation.contactEmail]);
  if (presentation?.ownerPhone) meta.push(["负责人电话", presentation.ownerPhone]);
  if (presentation?.ownerEmail) meta.push(["负责人邮箱", presentation.ownerEmail]);
  meta.push(["呈现模式", mode === "man_day" ? "按人天明细" : "按模块打包"]);
  meta.push(["价目表版本", `v${breakdown.priceBookVersion}`]);
  meta.push([], ["报价明细", ""]);

  const header = ["No.", "项目 / 交付内容", "分类", "数量", "单价（元）", "金额（元）"];
  const rows: (string | number)[][] = lines.map((line, index) => [
    index + 1,
    line.label,
    QUOTE_LINE_CATEGORY_LABELS[line.category] + (line.informational ? "（仅说明，不计入合计）" : ""),
    line.workload,
    // 单价仅展示服务端快照推算值（amount/quantity），不参与任何计算。
    line.informational || line.quantity <= 0 ? "" : round2(yuan(line.amountCents) / line.quantity),
    yuan(line.amountCents),
  ]);
  const moneyRows: (string | number)[][] = [];
  if (isProject) moneyRows.push(["", "人力与费用小计", "", "", "", yuan(totals.subtotalCents)]);
  else {
    moneyRows.push(["", "订阅费原价", "", "", "", yuan(totals.recurringGrossCents)]);
    moneyRows.push(["", "一次性费用", "", "", "", yuan(totals.oneTimeGrossCents)]);
    moneyRows.push(["", "小计", "", "", "", yuan(totals.subtotalCents)]);
  }
  moneyRows.push(["", "折扣合计", "", "", "", -yuan(totals.discountCents)]);
  moneyRows.push(["", breakdown.config.taxMode === "inclusive" ? "其中税额（含税）" : "增值税", "", "", "", yuan(totals.taxCents)]);
  moneyRows.push(["", "价税合计", "", "", "", yuan(totals.totalCents)]);
  moneyRows.push(["", "人民币大写", "", "", "", formatCentsInChinese(totals.totalCents)]);

  if (presentation?.deliveryScope) moneyRows.push(["", "交付范围", "", "", "", presentation.deliveryScope]);
  if (presentation?.paymentTerms) moneyRows.push(["", "付款条款", "", "", "", presentation.paymentTerms]);
  if (presentation?.notes) moneyRows.push(["", "备注", "", "", "", presentation.notes]);

  const ws = XLSX.utils.aoa_to_sheet([...meta, header, ...rows, [], ...moneyRows]);
  ws["!cols"] = [{ wch: 6 }, { wch: 44 }, { wch: 16 }, { wch: 22 }, { wch: 14 }, { wch: 16 }];
  // 金额仍以服务端快照为准；合计公式只引用其小计、折扣与税额，不在 Excel 重定价。
  const baseRow = meta.length + 1 + rows.length + 1;
  const labelRow = (label: string) => baseRow + moneyRows.findIndex(row => row[1] === label) + 1;
  const subtotalRow = labelRow(isProject ? "人力与费用小计" : "小计");
  const discountRow = labelRow("折扣合计");
  const taxRow = labelRow(breakdown.config.taxMode === "inclusive" ? "其中税额（含税）" : "增值税");
  const totalRow = labelRow("价税合计");
  ws[`F${totalRow}`] = { t: "n", v: yuan(totals.totalCents), f: `ROUND(F${subtotalRow}+F${discountRow}${breakdown.config.taxMode === "exclusive" ? `+F${taxRow}` : ""},2)`, z: "#,##0.00" };
  for (let row = meta.length + 2; row <= totalRow; row++) {
    const cell = ws[`F${row}`]; if (cell?.t === "n") cell.z = "#,##0.00";
  }
  XLSX.utils.book_append_sheet(wb, ws, "报价单");
  return wb;
}

/** xlsx 二进制（供 Blob 下载）。 */
export function quoteWorkbookToArrayBuffer(wb: XLSX.WorkBook): ArrayBuffer {
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}¥${(Math.abs(cents) / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * 封面 PNG：SVG 渲染（标题/客户/编号/总价/日期/条目数），数据来自报价真实数据。
 * 返回 SVG 字符串；PNG 光栅化由调用方在浏览器 canvas 完成。
 */
export function buildCoverSvg(
  quote: ExportQuote,
  breakdown: QuoteBreakdown,
  companyFullName: string = DEFAULT_SHEET_COMPANY.fullName
): string {
  const totals = breakdown.totals;
  const lineCount = breakdown.lines.length;
  const escape = (text: string) => escapeHtml(text);
  const titleLines = Array.from(quote.title).reduce<string[]>((lines, char, index) => { const n = Math.floor(index / 20); lines[n] = (lines[n] ?? "") + char; return lines; }, []);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1697" viewBox="0 0 1200 1697">
  <rect width="1200" height="1697" fill="#ffffff"/>
  <rect x="0" y="0" width="1200" height="16" fill="#d00018"/>
  <rect x="96" y="180" width="72" height="6" fill="#d00018"/>
  <text x="96" y="150" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="#71717a" letter-spacing="8">报价单 · QUOTATION</text>
  <text x="96" y="270" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="44" font-weight="600" fill="#18181b">${titleLines.slice(0, 3).map((line, index) => `<tspan x="96" dy="${index === 0 ? 0 : 54}">${escape(line)}</tspan>`).join("")}</text>
  <text x="96" y="410" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="30" fill="#52525b">致 ${escape(quote.customerName)}</text>
  <line x1="96" y1="480" x2="1104" y2="480" stroke="#e4e4e7" stroke-width="2"/>
  <text x="96" y="540" font-family="PingFang SC, Microsoft YaHei, monospace" font-size="22" fill="#71717a">编号 ${escape(quote.quoteNo)} · ${escape(docDate(quote.createdAt))} · ${lineCount} 个明细项</text>
  <text x="96" y="760" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" fill="#71717a" letter-spacing="4">价税合计 / TOTAL</text>
  <text x="96" y="860" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="96" font-weight="600" fill="#a30c1c">${escape(formatMoney(totals.totalCents))}</text>
  <text x="96" y="920" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" fill="#3f3f46">人民币大写：${formatCentsInChinese(totals.totalCents)}</text>
  <line x1="96" y1="1000" x2="1104" y2="1000" stroke="#e4e4e7" stroke-width="2"/>
  <text x="96" y="1580" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="#a1a1aa">${escape(companyFullName)}</text>
  <rect x="0" y="1681" width="1200" height="16" fill="#d00018"/>
</svg>`;
}
