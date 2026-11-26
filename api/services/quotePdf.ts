/**
 * 报价单 A4 PDF 生成器。
 *
 * 与合同/确认单 PDF 同一路线：@napi-rs/canvas + minipdf（页面图像 + 可搜索文本层），
 * 中文字体由 api/lib/pdfCjkFonts 统一解析；自动分页、跨页重复表头、页脚编号。
 * 金额全部取自 revision.breakdownJson，与 A4 / Excel / Word 同源，不写入内部成本与毛利。
 */
import type { Canvas, SKRSContext2D } from "@napi-rs/canvas";
import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { clientQuoteLines, type ClientQuoteLine, type PresentationMode } from "@contracts/quoteExport";
import { formatCentsDecimal, formatCentsInChinese } from "@contracts/money";
import { A4_HEIGHT_PT, A4_WIDTH_PT, buildPdf, type PdfPage, type PdfTextRun } from "../lib/minipdf";
import { pdfFontCss, resolvePdfCjkFonts } from "../lib/pdfCjkFonts";

const PAGE_W = A4_WIDTH_PT;
const PAGE_H = A4_HEIGHT_PT;
const MARGIN = 46;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 54;
const SCALE = 2.4;
const LINE_FACTOR = 1.55;

const ZINC_900 = "#18181b";
const ZINC_800 = "#27272a";
const ZINC_700 = "#3f3f46";
const ZINC_600 = "#52525b";
const ZINC_500 = "#71717a";
const ZINC_400 = "#a1a1aa";
const ZINC_300 = "#d4d4d8";
const ZINC_200 = "#e4e4e7";
const ZINC_100 = "#f4f4f5";
const ZINC_50 = "#fafafa";
const RED = "#d00018";
const RED_DARK = "#a30c1c";

export type QuotePdfInput = {
  quote: {
    quoteNo: string;
    title: string;
    customerName: string;
    ownerName?: string | null;
    ownerUsername?: string | null;
    createdAt?: Date | string | number | null;
  };
  revisionNo: number;
  priceBookVersion: number;
  breakdown: QuoteBreakdown;
  presentation: QuotePresentation | null;
  mode: PresentationMode;
  company: { fullName: string; website?: string; defaultOwnerPhone?: string; defaultOwnerEmail?: string };
};

type Column = {
  width: number;
  size?: number;
  bold?: boolean;
  shade?: string;
  color?: string;
  align?: "left" | "center" | "right";
};

export function quoteMoney(cents: number): string {
  const [whole, fraction] = formatCentsDecimal(Math.round(cents)).split(".");
  const negative = whole.startsWith("-");
  const digits = (negative ? whole.slice(1) : whole).replace(/^0+(?=\d)/, "");
  return `${negative ? "-" : ""}¥${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

function docDate(value: Date | string | number | null | undefined): string {
  if (value == null || value === "") return "-";
  const date = typeof value === "number" ? new Date(value < 10_000_000_000 ? value * 1000 : value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${date.getFullYear()} 年 ${String(date.getMonth() + 1).padStart(2, "0")} 月 ${String(date.getDate()).padStart(2, "0")} 日`;
}

function taxRateLabel(taxCents: number, subtotalCents: number): string {
  if (subtotalCents <= 0 || taxCents <= 0) return "";
  return `${Number(((taxCents / subtotalCents) * 100).toFixed(2))}%`;
}

function unitPriceText(line: ClientQuoteLine): string {
  if (line.informational || line.quantity <= 0) return "—";
  return quoteMoney(Math.round(line.amountCents / line.quantity));
}

/** 第二行小字只取条目的交付说明；没有说明就不显示，不暴露内部成本分类。 */
function deliverableNote(breakdown: QuoteBreakdown, line: ClientQuoteLine): string | null {
  const mixedItems = breakdown.config.mode === "project" ? breakdown.config.mixedItems ?? [] : [];
  const itemId = line.sourceItemId ?? (line.key.startsWith("mixed-") ? line.key.slice("mixed-".length) : null);
  if (!itemId) return null;
  return mixedItems.find(item => item.id === itemId)?.note?.trim() || null;
}

export async function buildQuotePdf(input: QuotePdfInput): Promise<Buffer> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const fonts = await resolvePdfCjkFonts();
  const doc = input;
  const breakdown = doc.breakdown;
  const totals = breakdown.totals;
  const presentation = doc.presentation;
  const lines = clientQuoteLines(breakdown, doc.mode).filter(line => line.category !== "tax");
  const isProject = breakdown.config.mode === "project";
  const owner = doc.quote.ownerName || doc.quote.ownerUsername || "-";
  const ownerPhone = presentation?.ownerPhone || doc.company.defaultOwnerPhone || "";
  const ownerEmail = presentation?.ownerEmail || doc.company.defaultOwnerEmail || "";
  const contact = [presentation?.contactName, presentation?.contactPhone].filter(Boolean).join(" · ");
  const quoteTypeLabel = isProject ? "交付服务报价" : "产品订阅报价";
  const taxMode = breakdown.config.taxMode === "inclusive" ? "含税价" : "未税价";
  const taxLabel = taxRateLabel(totals.taxCents, totals.subtotalCents);

  const pages: PdfPage[] = [];
  let ctx!: SKRSContext2D;
  let canvas!: Canvas;
  let runs: PdfTextRun[] = [];
  let y = MARGIN;
  let pageIndex = 0;

  const fontOf = (bold: boolean, size: number) => pdfFontCss(bold ? fonts.bold : fonts.regular, size);

  function newPage() {
    canvas = createCanvas(Math.round(PAGE_W * SCALE), Math.round(PAGE_H * SCALE)) as Canvas;
    ctx = canvas.getContext("2d");
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    runs = [];
    y = MARGIN;
    pageIndex += 1;
  }

  function endPage() {
    ctx.fillStyle = ZINC_200;
    ctx.fillRect(MARGIN, PAGE_H - 40, CONTENT_W, 0.6);
    ctx.fillStyle = ZINC_400;
    ctx.font = fontOf(false, 7.5);
    const footer = doc.company.fullName;
    ctx.fillText(footer, MARGIN, PAGE_H - 28);
    const label = `${doc.quote.quoteNo} · 第 ${pageIndex} 页`;
    const width = ctx.measureText(label).width;
    ctx.fillText(label, PAGE_W - MARGIN - width, PAGE_H - 28);
    runs.push({ text: footer, x: MARGIN, y: 28, size: 7.5 });
    runs.push({ text: label, x: PAGE_W - MARGIN - width, y: 28, size: 7.5 });
    pages.push({
      jpeg: canvas.toBuffer("image/jpeg", 88),
      imageWidth: canvas.width,
      imageHeight: canvas.height,
      runs,
    });
  }

  function text(
    x: number,
    baseline: number,
    value: string,
    options: { size: number; bold?: boolean; color?: string; align?: "left" | "center" | "right"; maxWidth?: number },
  ) {
    const size = options.size;
    ctx.font = fontOf(Boolean(options.bold), size);
    ctx.fillStyle = options.color ?? ZINC_900;
    const width = ctx.measureText(value).width;
    let drawX = x;
    if (options.align === "center" && options.maxWidth) drawX = x + (options.maxWidth - width) / 2;
    else if (options.align === "right" && options.maxWidth) drawX = x + options.maxWidth - width;
    ctx.fillText(value, drawX, baseline);
    runs.push({ text: value, x: drawX, y: PAGE_H - baseline, size });
  }

  function wrap(value: string, maxWidth: number, size: number, bold = false): string[] {
    const out: string[] = [];
    for (const raw of String(value ?? "").split("\n")) {
      if (!raw.trim()) {
        out.push("");
        continue;
      }
      let current = "";
      for (const char of [...raw]) {
        const next = current + char;
        ctx.font = fontOf(bold, size);
        // 中文避头尾：标点不单独起行，宁可让上一行略微超宽。
        const punctuation = /^[。，、；：！？）》」』”’·]$/.test(char);
        if (!punctuation && ctx.measureText(next).width > maxWidth && current) {
          out.push(current);
          current = char;
        } else {
          current = next;
        }
      }
      if (current) out.push(current);
    }
    return out.length ? out : [""];
  }

  const columns: Column[] = [
    { width: 26, size: 7.5, color: ZINC_500 },
    { width: 281, size: 9, color: ZINC_900 },
    { width: 70, size: 8, color: ZINC_600, align: "right" },
    { width: 60, size: 8, color: ZINC_600, align: "right" },
    { width: 66, size: 8.5, color: ZINC_900, align: "right", bold: true },
  ];

  function measureLineRow(line: ClientQuoteLine) {
    const note = deliverableNote(breakdown, line);
    const itemLines = wrap(line.label, columns[1].width - 10, 9).length
      + (note ? wrap(note, columns[1].width - 10, 7.5).length : 0)
      + (presentation?.showLineExplanations && line.explanation ? wrap(`计价依据：${line.explanation}`, columns[1].width - 10, 7.5).length : 0);
    const maxLines = Math.max(itemLines, 1);
    return Math.max(20, maxLines * 10.6 + 9);
  }

  function drawHeaderRow() {
    const headerColumns: Column[] = columns.map(column => ({ ...column, size: 7.5, bold: true, shade: ZINC_100, color: ZINC_500 }));
    let x = MARGIN;
    const height = 20;
    headerColumns.forEach(column => {
      ctx.fillStyle = column.shade ?? "#ffffff";
      ctx.fillRect(x, y, column.width, height);
      x += column.width;
    });
    x = MARGIN;
    const labels = ["No.", "项目 / 交付内容", "数量", "单价", "金额"];
    labels.forEach((label, index) => {
      const column = headerColumns[index];
      text(x + 5, y + 13, label, { size: 7.5, bold: true, color: ZINC_500, align: column.align, maxWidth: column.width - 10 });
      x += column.width;
    });
    ctx.fillStyle = ZINC_300;
    ctx.fillRect(MARGIN, y + height, CONTENT_W, 0.5);
    y += height;
  }

  function drawLineRow(line: ClientQuoteLine, index: number) {
    const height = measureLineRow(line);
    if (y + height > BOTTOM) {
      endPage();
      newPage();
      drawHeaderRow();
    }
    const note = deliverableNote(breakdown, line);
    let x = MARGIN;
    text(x + 5, y + 13, String(index + 1).padStart(2, "0"), { size: 7.5, color: ZINC_500 });
    x += columns[0].width;
    let baseline = y + 12;
    for (const row of wrap(line.label, columns[1].width - 10, 9)) {
      text(x + 5, baseline, row, { size: 9, color: ZINC_900 });
      baseline += 9 * LINE_FACTOR;
    }
    if (note) {
      for (const row of wrap(`${note}${line.informational ? " · 仅说明，不计入合计" : ""}`, columns[1].width - 10, 7.5)) {
        text(x + 5, baseline, row, { size: 7.5, color: ZINC_500 });
        baseline += 7.5 * LINE_FACTOR + 0.5;
      }
    }
    if (presentation?.showLineExplanations && line.explanation) {
      for (const row of wrap(`计价依据：${line.explanation}`, columns[1].width - 10, 7.5)) {
        text(x + 5, baseline, row, { size: 7.5, color: ZINC_500 });
        baseline += 7.5 * LINE_FACTOR + 0.5;
      }
    }
    x += columns[1].width;
    text(x, y + 13, line.workload, { size: 8, color: ZINC_600, align: "right", maxWidth: columns[2].width - 5 });
    x += columns[2].width;
    text(x, y + 13, unitPriceText(line), { size: 8, color: ZINC_600, align: "right", maxWidth: columns[3].width - 5 });
    x += columns[3].width;
    text(x, y + 13, quoteMoney(line.amountCents), { size: 8.5, bold: true, color: ZINC_900, align: "right", maxWidth: columns[4].width - 5 });
    ctx.fillStyle = ZINC_200;
    ctx.fillRect(MARGIN, y + height, CONTENT_W, 0.5);
    y += height;
  }

  // ── 抬头 ──
  newPage();
  text(MARGIN, y + 26, "报价单", { size: 24, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 40, "QUOTATION · 商业报价", { size: 7.5, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
  y += 50;
  ctx.fillStyle = RED;
  ctx.fillRect(MARGIN, y, CONTENT_W, 1.2);
  y += 18;

  // 左：客户 / 项目；右：元信息
  const leftWidth = 292;
  const rightX = MARGIN + leftWidth + 16;
  const rightWidth = CONTENT_W - leftWidth - 16;
  let leftY = y;
  text(MARGIN, leftY, "致 / TO", { size: 7.5, color: ZINC_500 });
  leftY += 15;
  text(MARGIN, leftY, doc.quote.customerName, { size: 13, bold: true, color: ZINC_900 });
  leftY += 24;
  text(MARGIN, leftY, "项目名称 / SUBJECT", { size: 7.5, color: ZINC_500 });
  leftY += 13;
  for (const row of wrap(doc.quote.title, leftWidth, 9.5)) {
    text(MARGIN, leftY, row, { size: 9.5, color: ZINC_800 });
    leftY += 9.5 * LINE_FACTOR;
  }

  const metaRows: Array<[string, string]> = [
    ["报价单号", doc.quote.quoteNo],
    ["报价版本", `v${doc.revisionNo}`],
    ["出具日期", docDate(doc.quote.createdAt)],
    ...(presentation?.validUntil ? [["报价有效期至", presentation.validUntil] as [string, string]] : []),
    ["负责人", owner],
    ...(ownerPhone ? [["负责人电话", ownerPhone] as [string, string]] : []),
    ...(ownerEmail ? [["负责人邮箱", ownerEmail] as [string, string]] : []),
    ...(contact ? [["联系人", contact] as [string, string]] : []),
    ...(presentation?.contactEmail ? [["联系邮箱", presentation.contactEmail] as [string, string]] : []),
  ];
  let rightY = y + 4;
  for (const [name, value] of metaRows) {
    text(rightX, rightY, name, { size: 7.5, color: ZINC_500 });
    text(rightX + 62, rightY, value, { size: 8, color: ZINC_800, align: "right", maxWidth: rightWidth - 62 });
    rightY += 12.5;
  }
  y = Math.max(leftY, rightY) + 14;

  // ── 明细表 ──
  text(MARGIN, y + 10, "报价明细", { size: 11, bold: true, color: ZINC_900 });
  text(MARGIN, y + 10, `${quoteTypeLabel} · 价目表 v${doc.priceBookVersion} · ${taxMode}`, {
    size: 7.5, color: ZINC_500, align: "right", maxWidth: CONTENT_W,
  });
  y += 20;
  drawHeaderRow();
  if (lines.length === 0) {
    text(MARGIN, y + 24, "该版本还没有可展示的明细。", { size: 9, color: ZINC_500, align: "center", maxWidth: CONTENT_W });
    y += 48;
  } else {
    lines.forEach((line, index) => drawLineRow(line, index));
  }

  // ── 合计 ──
  if (y + 96 > BOTTOM) {
    endPage();
    newPage();
  }
  y += 10;
  const boxHeight = isProject ? 88 : 108;
  const leftBoxWidth = 280;
  const rightBoxX = MARGIN + leftBoxWidth + 8;
  const rightBoxWidth = CONTENT_W - leftBoxWidth - 8;
  ctx.fillStyle = ZINC_50;
  ctx.fillRect(MARGIN, y, leftBoxWidth, boxHeight);
  ctx.strokeStyle = ZINC_300;
  ctx.lineWidth = 0.7;
  ctx.strokeRect(MARGIN, y, leftBoxWidth, boxHeight);
  // 合计卡保持白底，品牌红只落在关键数字上；大面积浅粉底会把视线从明细表抢走。
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(rightBoxX, y, rightBoxWidth, boxHeight);
  ctx.strokeRect(rightBoxX, y, rightBoxWidth, boxHeight);

  const leftLines: Array<[string, string, boolean]> = isProject
    ? [
        ["未税小计", quoteMoney(totals.subtotalCents), false],
        ["折扣合计", quoteMoney(totals.discountCents > 0 ? -totals.discountCents : 0), false],
        [`${breakdown.config.taxMode === "inclusive" ? "其中税额" : "增值税"}${taxLabel ? `（${taxLabel}）` : ""}`, quoteMoney(totals.taxCents), true],
      ]
    : [
        ["订阅费原价", quoteMoney(totals.recurringGrossCents), false],
        ["一次性费用", quoteMoney(totals.oneTimeGrossCents), false],
        ["未税小计", quoteMoney(totals.subtotalCents), false],
        ["折扣合计", quoteMoney(totals.discountCents > 0 ? -totals.discountCents : 0), false],
        [`${breakdown.config.taxMode === "inclusive" ? "其中税额" : "增值税"}${taxLabel ? `（${taxLabel}）` : ""}`, quoteMoney(totals.taxCents), true],
      ];
  let leftBaseline = y + 18;
  for (const [name, value, strong] of leftLines) {
    text(MARGIN + 12, leftBaseline, name, { size: 8, color: strong ? ZINC_900 : ZINC_600 });
    text(MARGIN + leftBoxWidth / 2, leftBaseline, value, { size: strong ? 9 : 8, bold: strong, color: ZINC_900, align: "right", maxWidth: leftBoxWidth / 2 - 12 });
    leftBaseline += 16;
  }

  ctx.fillStyle = RED;
  ctx.fillRect(rightBoxX + 12, y + 12, 3, 3);
  text(rightBoxX + 20, y + 18, "价税合计 / TOTAL", { size: 7.5, color: ZINC_500 });
  const totalNote = breakdown.config.taxMode === "inclusive" ? "含税价" : taxLabel ? `未税小计 + ${taxLabel} 增值税` : "";
  if (totalNote) {
    text(rightBoxX + 12, y + 18, totalNote, { size: 7, color: ZINC_400, align: "right", maxWidth: rightBoxWidth - 24 });
  }
  text(rightBoxX + 12, y + 48, quoteMoney(totals.totalCents), { size: 20, bold: true, color: RED_DARK, align: "right", maxWidth: rightBoxWidth - 24 });
  ctx.fillStyle = ZINC_200;
  ctx.fillRect(rightBoxX + 12, y + 56, rightBoxWidth - 24, 0.5);
  text(rightBoxX + 12, y + 70, `人民币大写：${formatCentsInChinese(totals.totalCents)}`, { size: 7.5, color: ZINC_700, align: "right", maxWidth: rightBoxWidth - 24 });
  y += boxHeight + 12;

  // ── 条款 ──
  const terms: Array<[string, string]> = [];
  if (presentation?.deliveryScope) terms.push(["交付范围 / SCOPE", presentation.deliveryScope]);
  if (presentation?.paymentTerms) terms.push(["付款条款 / TERMS", presentation.paymentTerms]);
  if (presentation?.notes) terms.push(["备注 / NOTES", presentation.notes]);
  for (const [name, body] of terms) {
    if (y + 40 > BOTTOM) {
      endPage();
      newPage();
    }
    text(MARGIN, y + 9, name, { size: 7.5, color: ZINC_500 });
    y += 14;
    for (const row of wrap(body, CONTENT_W, 9)) {
      if (y + 14 > BOTTOM) {
        endPage();
        newPage();
      }
      text(MARGIN, y + 9, row, { size: 9, color: ZINC_700 });
      y += 9 * LINE_FACTOR + 1;
    }
    y += 8;
  }

  // ── 页脚（正文末）──
  // 末页溯源信息只占约 14pt；放不下就略过，绝不为它单独开一页（公司名和单号已由每页页脚承载）。
  if (y + 18 <= BOTTOM) {
    ctx.fillStyle = ZINC_200;
    ctx.fillRect(MARGIN, y, CONTENT_W, 0.6);
    y += 12;
    // 末页脚只补溯源信息；公司名与单号已在每页页脚，重复出现会显得啰嗦。
    text(MARGIN, y, "本报价单由报价系统按价目表自动计算生成", { size: 7, color: ZINC_400 });
    if (doc.company.website) {
      text(MARGIN, y, doc.company.website, { size: 7, color: ZINC_400, align: "right", maxWidth: CONTENT_W });
    }
  }

  endPage();
  return buildPdf(pages, { title: `报价单 ${doc.quote.quoteNo}`, subject: doc.quote.title, author: "FDE 技术交付中心", creator: "FDE 报价系统" });
}
