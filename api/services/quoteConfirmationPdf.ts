/**
 * 《客户需求与报价确认单》A4 PDF 生成器。
 *
 * 无第三方依赖：@napi-rs/canvas 用系统 Noto CJK 字体把页面渲染成 JPEG，
 * 由 api/lib/minipdf 组装为 PDF（图像层 + 不可见可检索文本层）。
 * 固定列宽表格 + 自动换行 + 跨页重复表头 + 页脚页码，桌面与手机打印均可用。
 */
import { existsSync } from "node:fs";
import type { Canvas, SKRSContext2D } from "@napi-rs/canvas";
import type { QuoteConfirmationDocument } from "@contracts/quoteConfirmation";
import { A4_HEIGHT_PT, A4_WIDTH_PT, buildPdf, type PdfPage, type PdfTextRun } from "../lib/minipdf";
import { VENDOR_FOOTER } from "./quoteConfirmationService";

const FONT_CANDIDATES: Array<{ path: string; family: string; weight: "normal" | "bold" }> = [
  { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", family: "confirm-cjk", weight: "normal" },
  { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", family: "confirm-cjk-bold", weight: "bold" },
  { path: "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", family: "confirm-cjk-fallback", weight: "normal" },
];

const FONTS = { ready: false, regular: "sans-serif", bold: "sans-serif" };

export async function ensurePdfFonts(): Promise<{ regular: string; bold: string }> {
  if (FONTS.ready) return { regular: FONTS.regular, bold: FONTS.bold };
  const { GlobalFonts } = await import("@napi-rs/canvas");
  let regular = "";
  let bold = "";
  for (const candidate of FONT_CANDIDATES) {
    if (!existsSync(candidate.path)) continue;
    try {
      GlobalFonts.registerFromPath(candidate.path, candidate.family);
      if (candidate.weight === "normal" && !regular) regular = candidate.family;
      if (candidate.weight === "bold" && !bold) bold = candidate.family;
    } catch {
      // 单个字体注册失败不影响其它候选。
    }
  }
  FONTS.regular = regular || "sans-serif";
  FONTS.bold = bold || regular || "sans-serif";
  FONTS.ready = true;
  return { regular: FONTS.regular, bold: FONTS.bold };
}

const PAGE_W = A4_WIDTH_PT;
const PAGE_H = A4_HEIGHT_PT;
const MARGIN = 42;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 58;
const SCALE = 2.4;

const ZINC_900 = "#18181b";
const ZINC_700 = "#3f3f46";
const ZINC_500 = "#71717a";
const ZINC_400 = "#a1a1aa";
const ZINC_200 = "#e4e4e7";
const ZINC_100 = "#f4f4f5";
const ZINC_50 = "#fafafa";
const RED_700 = "#b91c1c";

export type PdfColumn = {
  width: number;
  align?: "left" | "center" | "right";
  bold?: boolean;
  size?: number;
  shade?: string;
  color?: string;
};

const LINE_FACTOR = 1.42;

export async function buildConfirmationPdf(doc: QuoteConfirmationDocument): Promise<Buffer> {
  await ensurePdfFonts();
  const { createCanvas } = await import("@napi-rs/canvas");
  const fonts = { regular: FONTS.regular, bold: FONTS.bold };

  const pages: PdfPage[] = [];
  let ctx!: SKRSContext2D;
  let canvas!: Canvas;
  let runs: PdfTextRun[] = [];
  let y = MARGIN;
  let pageIndex = 0;

  const fontOf = (bold: boolean, size: number) => `${bold ? fonts.bold : fonts.regular} ${size}px`;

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
    ctx.fillRect(MARGIN, PAGE_H - 44, CONTENT_W, 0.6);
    ctx.fillStyle = ZINC_400;
    ctx.font = fontOf(false, 8);
    const footerY = PAGE_H - 32;
    ctx.fillText(VENDOR_FOOTER, MARGIN, footerY);
    const label = `${doc.quoteNo}\u3000第 ${pageIndex} 页`;
    const width = ctx.measureText(label).width;
    ctx.fillText(label, PAGE_W - MARGIN - width, footerY);
    runs.push({ text: VENDOR_FOOTER, x: MARGIN, y: PAGE_H - footerY, size: 8 });
    runs.push({ text: label, x: PAGE_W - MARGIN - width, y: PAGE_H - footerY, size: 8 });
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

  function wrap(value: string, maxWidth: number, size: number, bold: boolean): string[] {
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
        if (ctx.measureText(next).width > maxWidth && current) {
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

  function measureRow(cells: string[], columns: PdfColumn[], padY: number) {
    const lines = cells.map((value, index) => {
      const column = columns[index];
      return wrap(value, column.width - 10, column.size ?? 9, Boolean(column.bold));
    });
    const size = Math.max(...columns.map(column => column.size ?? 9));
    const maxLines = Math.max(...lines.map(entry => entry.length));
    return { lines, height: Math.max(18, maxLines * size * LINE_FACTOR + padY * 2) };
  }

  function drawRow(cells: string[], columns: PdfColumn[], padY = 5, forceBold = false) {
    const { lines, height } = measureRow(cells, columns, padY);
    let x = MARGIN;
    columns.forEach((column, index) => {
      if (column.shade) {
        ctx.fillStyle = column.shade;
        ctx.fillRect(x, y, column.width, height);
      }
      const size = column.size ?? 9;
      let baseline = y + padY + size * 1.02;
      for (const line of lines[index]) {
        if (line) {
          text(x + 5, baseline, line, {
            size,
            bold: forceBold || column.bold,
            color: column.color ?? ZINC_700,
            align: column.align,
            maxWidth: column.width - 10,
          });
        }
        baseline += size * LINE_FACTOR;
      }
      x += column.width;
    });
    ctx.fillStyle = ZINC_200;
    ctx.fillRect(MARGIN, y + height, CONTENT_W, 0.5);
    y += height;
    return height;
  }

  /** 带表头的表格：表头行在每页顶部重复，行不跨页拆分。 */
  function table(header: string[], rows: string[][], columns: PdfColumn[]) {
    const headerColumns: PdfColumn[] = columns.map(column => ({
      ...column,
      bold: true,
      shade: ZINC_100,
      color: ZINC_500,
      size: 8.5,
    }));
    const drawHeader = () => drawRow(header, headerColumns, 5, true);
    if (y + 20 > BOTTOM) {
      endPage();
      newPage();
    }
    drawHeader();
    for (const row of rows) {
      const needed = measureRow(row, columns, 5).height;
      if (y + needed > BOTTOM) {
        endPage();
        newPage();
        drawHeader();
      }
      drawRow(row, columns);
    }
  }

  function section(index: string, title: string) {
    if (y + 40 > BOTTOM) {
      endPage();
      newPage();
    }
    y += 12;
    text(MARGIN, y + 4, index, { size: 11, bold: true, color: RED_700 });
    text(MARGIN + 16, y + 4, title, { size: 11, bold: true, color: ZINC_900 });
    y += 12;
    ctx.fillStyle = ZINC_200;
    ctx.fillRect(MARGIN, y, CONTENT_W, 0.6);
    y += 8;
  }

  function paragraphLines(value: string, size: number, color: string) {
    const lines = wrap(value, CONTENT_W, size, false);
    for (const line of lines) {
      if (y + 14 > BOTTOM) {
        endPage();
        newPage();
      }
      text(MARGIN, y + size * 0.95, line, { size, color });
      y += size * LINE_FACTOR + 1;
    }
  }

  newPage();

  text(MARGIN, y + 22, "客户需求与报价确认单", { size: 19, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 36, "CUSTOMER REQUIREMENT & QUOTATION CONFIRMATION", { size: 7, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 52, `单号 ${doc.quoteNo}\u3000·\u3000版本 v${doc.summary.revisionNo}\u3000·\u3000${doc.issuedOn}`, {
    size: 8.5,
    color: ZINC_500,
    align: "center",
    maxWidth: CONTENT_W,
  });
  y += 58;
  ctx.fillStyle = RED_700;
  ctx.fillRect(MARGIN, y, CONTENT_W, 1.4);
  y += 2;

  const kvColumns: PdfColumn[] = [
    { width: 112, size: 8.5, bold: true, shade: ZINC_50, color: ZINC_500 },
    { width: CONTENT_W - 112, size: 9, color: ZINC_700 },
  ];

  section("一", "双方与单据信息");
  table(
    ["项目", "内容"],
    [
      ["客户名称（甲方）", doc.customer.name],
      ["服务提供方（乙方）", VENDOR_FOOTER],
      ["报价单号 / 版本", `${doc.quoteNo} / v${doc.summary.revisionNo}`],
      ["报价类型", doc.summary.modeLabel],
      ["出具日期", doc.issuedOn],
      ["回复期限", `请于 ${doc.replyDeadline} 前回复`],
      ["我方负责人", doc.ownerName],
      ["联系方式", [doc.vendor.contactName, doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean).join(" · ") || doc.ownerName || "-"],
    ],
    kvColumns,
  );

  section("二", "报价摘要");
  table(
    ["项目", "内容"],
    [
      ["未税小计", doc.summary.subtotalText],
      ["折扣", doc.summary.discountText],
      ["增值税", doc.summary.taxText],
      ["价税合计", `${doc.summary.totalText}（${doc.summary.priceModeLabel}）`],
      ["金额大写", doc.summary.totalChinese || "-"],
      ["工作量口径", doc.summary.workloadText],
      ["交付范围", doc.summary.deliveryText],
      ["报价有效期", doc.summary.validUntil ?? "待双方确认"],
      ["价目表版本", `v${doc.summary.priceBookVersion}`],
    ],
    kvColumns,
  );
  y += 4;
  paragraphLines("说明：上表金额以报价系统当前版本计算，确认单本身不改变任何金额；正式合同金额以双方签署文本为准。", 7.5, ZINC_500);

  section("三", "客户待确认事项");
  paragraphLines("请在「客户确认结论」栏标注同意 / 修改 / 待定；需要修改的请在「客户填写栏」写明具体意见，空白视为尚未确认。", 7.5, ZINC_500);
  y += 2;

  const itemsColumns: PdfColumn[] = [
    { width: 26, size: 8, align: "center", color: ZINC_500 },
    { width: 70, size: 8.5, bold: true, color: ZINC_700 },
    { width: CONTENT_W - 26 - 70 - 104, size: 8.5, color: ZINC_700 },
    { width: 104, size: 8, color: ZINC_700 },
  ];
  table(
    ["No.", "事项", "我方默认假设 / 待确认内容", "客户确认结论 / 填写栏"],
    doc.items.map((item, index) => [
      String(index + 1).padStart(2, "0"),
      item.topic,
      item.assumption ? `${item.question}\n我方默认假设：${item.assumption}` : item.question,
      item.replyMode === "fill_blank"
        ? `□ 同意\u3000□ 修改\u3000□ 待定\n客户填写：\n${item.placeholder ?? ""}`
        : "□ 同意\u3000□ 修改\u3000□ 待定\n客户说明：",
    ]),
    itemsColumns,
  );

  section("四", "回复期限与确认方式");
  paragraphLines(
    `请于 ${doc.replyDeadline} 前（共 ${doc.replyDeadlineDays} 天）将本确认单回复至我方负责人；逐项确认或提出修改意见后，双方按确认结果进入合同签署与排期。逾期未回复时，我方将按最新口径重新出具报价。`,
    8.5,
    ZINC_700,
  );

  y += 10;
  const half = Math.floor(CONTENT_W / 2);
  const signHeader: PdfColumn[] = [
    { width: half, size: 9, bold: true, align: "center", color: ZINC_700, shade: ZINC_50 },
    { width: CONTENT_W - half, size: 9, bold: true, align: "center", color: ZINC_700, shade: ZINC_50 },
  ];
  const signBody: PdfColumn[] = [
    { width: half, size: 8.5, color: ZINC_700 },
    { width: CONTENT_W - half, size: 8.5, color: ZINC_700 },
  ];
  if (y + 26 > BOTTOM) {
    endPage();
    newPage();
  }
  drawRow(["客户方确认（甲方）", "服务提供方（乙方）"], signHeader, 5, true);
  drawRow(
    [
      `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n联系邮箱 / 电话：\n\n日期：      年    月    日\u3000\u3000（盖章）`,
      `单位名称：${VENDOR_FOOTER}\n\n授权代表（签字）：\n\n联系邮箱 / 电话：${[doc.vendor.contactEmail, doc.vendor.contactPhone].filter(Boolean).join(" / ") || "-"}\n\n日期：      年    月    日\u3000\u3000（盖章）`,
    ],
    signBody,
    8,
  );

  y += 6;
  if (y + 16 > BOTTOM) {
    endPage();
    newPage();
  }
  text(MARGIN, y + 8, `本确认单由报价系统按报价 ${doc.quoteNo} v${doc.summary.revisionNo} 生成，共 ${doc.items.length} 项待确认事项。`, {
    size: 7.5,
    color: ZINC_500,
  });

  endPage();

  return buildPdf(pages, {
    title: `客户需求与报价确认单 ${doc.quoteNo}`,
    subject: doc.title,
    author: VENDOR_FOOTER,
  });
}
