/**
 * 《技术开发与服务合同（初稿）》A4 PDF 生成器。
 *
 * 与确认单 PDF 同一路线：@napi-rs/canvas + minipdf，Noto CJK 字体，
 * 自动分页、跨页重复表头、页脚编号。内容只取合同对客字段。
 */
import { existsSync } from "node:fs";
import type { Canvas, SKRSContext2D } from "@napi-rs/canvas";
import type { QuoteContractDocument } from "@contracts/quoteContract";
import { A4_HEIGHT_PT, A4_WIDTH_PT, buildPdf, type PdfPage, type PdfTextRun } from "../lib/minipdf";

const FONT_CANDIDATES: Array<{ path: string; family: string; weight: "normal" | "bold" }> = [
  { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", family: "contract-cjk", weight: "normal" },
  { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", family: "contract-cjk-bold", weight: "bold" },
  { path: "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", family: "contract-cjk-fallback", weight: "normal" },
];

const FONTS = { ready: false, regular: "sans-serif", bold: "sans-serif" };

export async function ensureContractPdfFonts(): Promise<{ regular: string; bold: string }> {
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
const MARGIN = 46;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 58;
const SCALE = 2.4;
const LINE_FACTOR = 1.55;

const ZINC_900 = "#18181b";
const ZINC_700 = "#3f3f46";
const ZINC_500 = "#71717a";
const ZINC_400 = "#a1a1aa";
const ZINC_200 = "#e4e4e7";
const ZINC_100 = "#f4f4f5";
const ZINC_50 = "#fafafa";
const RED_700 = "#b91c1c";

export type ContractPdfColumn = {
  width: number;
  size?: number;
  bold?: boolean;
  shade?: string;
  color?: string;
  align?: "left" | "center" | "right";
  valignTop?: boolean;
};

export async function buildContractPdf(doc: QuoteContractDocument): Promise<Buffer> {
  await ensureContractPdfFonts();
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
    ctx.fillText(doc.vendor.name, MARGIN, footerY);
    const label = `${doc.contractNo}\u3000第 ${pageIndex} 页`;
    const width = ctx.measureText(label).width;
    ctx.fillText(label, PAGE_W - MARGIN - width, footerY);
    runs.push({ text: doc.vendor.name, x: MARGIN, y: PAGE_H - footerY, size: 8 });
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

  function measureRow(cells: string[], columns: ContractPdfColumn[], padY: number) {
    const lines = cells.map((value, index) => {
      const column = columns[index];
      return wrap(value, column.width - 10, column.size ?? 9, Boolean(column.bold));
    });
    const size = Math.max(...columns.map(column => column.size ?? 9));
    const maxLines = Math.max(...lines.map(entry => entry.length));
    return { lines, height: Math.max(18, maxLines * size * LINE_FACTOR + padY * 2) };
  }

  function drawRow(cells: string[], columns: ContractPdfColumn[], padY = 5, forceBold = false) {
    const { lines, height } = measureRow(cells, columns, padY);
    let x = MARGIN;
    columns.forEach((column, index) => {
      if (column.shade) {
        ctx.fillStyle = column.shade;
        ctx.fillRect(x, y, column.width, height);
      }
      const size = column.size ?? 9;
      let baseline = y + padY + size * 1.02;
      if (column.valignTop) baseline = y + padY + size;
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
  function table(header: string[], rows: string[][], columns: ContractPdfColumn[]) {
    const headerColumns: ContractPdfColumn[] = columns.map(column => ({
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

  function clauseText(value: string) {
    for (const line of wrap(value, CONTENT_W, 9, false)) {
      if (y + 14 > BOTTOM) {
        endPage();
        newPage();
      }
      text(MARGIN, y + 9, line, { size: 9, color: ZINC_700 });
      y += 9 * LINE_FACTOR + 1;
    }
  }

  const kvColumns: ContractPdfColumn[] = [
    { width: 110, size: 8.5, bold: true, shade: ZINC_50, color: ZINC_500 },
    { width: CONTENT_W - 110, size: 9, color: ZINC_700 },
  ];

  newPage();

  text(MARGIN, y + 22, "技术开发与服务合同（初稿）", { size: 18, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 36, "TECHNICAL DEVELOPMENT & SERVICE CONTRACT (DRAFT)", { size: 7, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 52, `合同编号 ${doc.contractNo}\u3000·\u3000依据报价 ${doc.quoteNo} v${doc.revisionNo}\u3000·\u3000${doc.issuedOn}`, {
    size: 8.5,
    color: ZINC_500,
    align: "center",
    maxWidth: CONTENT_W,
  });
  y += 58;
  ctx.fillStyle = RED_700;
  ctx.fillRect(MARGIN, y, CONTENT_W, 1.4);
  y += 2;

  section("一", "甲乙双方信息");
  table(
    ["项目", "内容"],
    [
      ["甲方（客户）", doc.customer.name],
      ["甲方联系人", [doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"],
      ["乙方（服务提供方）", doc.vendor.name],
      ["乙方联系方式", [doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"],
      ["项目名称", doc.title],
      ["报价依据", `${doc.quoteNo}（版本 v${doc.revisionNo}）`],
      ["合同编号", doc.contractNo],
      ["我方负责人", doc.ownerName],
    ],
    kvColumns,
  );

  section("二", "项目背景");
  clauseText(doc.content.background);

  section("三", "服务 / 货物范围（按报价明细展开）");
  table(
    ["No.", "交付内容", "数量 / 工作量", "金额"],
    doc.lines.map((line, index) => [
      String(index + 1).padStart(2, "0"),
      line.label,
      line.workload,
      line.amountText,
    ]),
    [
      { width: 26, size: 8.5, align: "center", color: ZINC_500 },
      { width: CONTENT_W - 26 - 118 - 92, size: 9 },
      { width: 118, size: 8.5, color: ZINC_700 },
      { width: 92, size: 9, align: "right" },
    ],
  );

  section("四", "交付物清单与交付验收方式");
  clauseText(doc.content.template.deliveryAcceptance);
  clauseText(`交付范围口径：${doc.deliveryText}；报价类型口径：${doc.modeLabel}。`);

  section("五", "合同价款");
  table(
    ["项目", "内容"],
    [
      ["计价口径", doc.priceModeLabel],
      ["未税小计", doc.amounts.subtotalText],
      ["折扣", doc.amounts.discountText],
      ["增值税", doc.amounts.taxText],
      ["价税合计", doc.amounts.totalText],
      ["价税合计（大写）", doc.amounts.totalChinese || "—"],
      ["报价有效期", doc.validUntil ?? "以报价单约定为准"],
    ],
    kvColumns,
  );
  y += 4;
  clauseText("说明：上表金额以报价系统对应版本计算，合同本身不改变任何金额；本合同为初稿，最终以双方签署文本为准。");

  section("六", "付款方式与节点");
  clauseText(doc.content.template.paymentTerms);

  section("七", "知识产权");
  clauseText(doc.content.template.intellectualProperty);

  section("八", "保密条款");
  clauseText(doc.content.template.confidentiality);

  section("九", "质保与售后");
  clauseText(doc.content.template.warranty);

  section("十", "违约责任");
  clauseText(doc.content.template.liability);

  section("十一", "争议解决");
  clauseText(doc.content.template.disputeResolution);

  section("十二", "签署页");
  const half = (CONTENT_W - 12) / 2;
  table(
    ["甲方（盖章）", "乙方（盖章）"],
    [
      [
        `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
        `单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
      ],
    ],
    [
      { width: half, size: 9, valignTop: true },
      { width: half, size: 9, valignTop: true },
    ],
  );
  y += 6;
  clauseText(
    `本合同初稿由报价系统依据报价单 ${doc.quoteNo}（版本 v${doc.revisionNo}）生成，合同编号 ${doc.contractNo}，当前状态：${doc.statusLabel}。`,
  );

  endPage();

  return buildPdf(pages, {
    title: `技术开发与服务合同 ${doc.contractNo}`,
    author: doc.vendor.name,
  });
}
