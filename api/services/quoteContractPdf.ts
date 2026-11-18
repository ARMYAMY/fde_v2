/**
 * 《技术开发与服务合同（初稿）》A4 PDF 生成器。
 *
 * 与确认单 PDF 同一路线：@napi-rs/canvas + minipdf，中文字体由 api/lib/pdfCjkFonts 统一解析，
 * 自动分页、跨页重复表头、页脚编号。内容只取合同对客字段。
 */
import type { Canvas, SKRSContext2D } from "@napi-rs/canvas";
import type { QuoteContractDocument } from "@contracts/quoteContract";
import { A4_HEIGHT_PT, A4_WIDTH_PT, buildPdf, type PdfPage, type PdfTextRun } from "../lib/minipdf";
import { pdfFontCss, resolvePdfCjkFonts } from "../lib/pdfCjkFonts";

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
  const { createCanvas } = await import("@napi-rs/canvas");
  const fonts = await resolvePdfCjkFonts();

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

  text(MARGIN, y + 22, "服务销售合同", { size: 18, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 36, "SERVICE SALES CONTRACT", { size: 7, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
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

  const meta = doc.content.meta;
  const clauses = doc.content.clauses;
  const partyContact = (party: QuoteContractDocument["customer"]) =>
    `${party.contactName || "以签署页授权代表为准"}${party.contactPhone ? `，联系电话：${party.contactPhone}` : ""}${party.contactEmail ? `，邮箱：${party.contactEmail}` : ""}`;
  const buyerContact = meta.customerContactText || partyContact(doc.customer);
  const buyerAddress = meta.customerAddress || doc.customer.address || "以双方书面确认的地址为准";

  table(
    ["项目", "内容"],
    [
      ["甲方", doc.customer.name],
      ["甲方联系人", buyerContact],
      ["甲方联系地址", buyerAddress],
      ["乙方", doc.vendor.name],
      ["乙方联系人", partyContact(doc.vendor)],
      ["乙方联系地址", doc.vendor.address || "以双方书面确认的地址为准"],
      ["项目名称", doc.title],
      ["报价依据", `${doc.quoteNo}（版本 v${doc.revisionNo}）`],
    ],
    kvColumns,
  );
  y += 4;
  clauseText(doc.content.background);

  section("一", "采购及服务内容");
  clauseText(clauses.purchaseService);

  section("二", "服务期限及相关信息");
  clauseText(clauses.serviceTerm);
  clauseText("2. 服务联系人：双方确定，在本合同有效期内，甲乙双方共同指定下授权人为本服务联系人：");
  clauseText(`甲方指定：${buyerContact}。`);
  clauseText(`乙方指定：${partyContact(doc.vendor)}。`);
  clauseText("任何一方变更上述服务联系人的，应当于变更前 5 日以书面形式通知另一方；未及时通知并影响本合同履行或造成损失的，应当承担相应责任。");

  section("三", "价款及支付");
  clauseText(clauses.payment);
  y += 4;
  table(
    ["项目", "内容"],
    [
      ["公司名称", doc.vendor.name],
      ["公司地址", doc.vendor.address || "—"],
      ["公司税号", doc.vendor.taxNo || "—"],
      ["开户行", doc.vendor.bankName || "—"],
      ["开户行账号", doc.vendor.bankAccount || "—"],
      ["行号", doc.vendor.bankCode || "—"],
      ["发票税率", meta.invoiceTaxRate || "以采购订单约定为准"],
    ],
    kvColumns,
  );

  section("四", "服务验收与异议");
  clauseText(clauses.acceptance);

  section("五", "所有权和知识产权");
  clauseText(clauses.intellectualProperty);

  section("六", "保密及合规要求");
  clauseText(clauses.confidentialityCompliance);

  section("七", "违约责任");
  clauseText(clauses.liability);

  section("八", "免责条款");
  clauseText(clauses.forceMajeure);

  section("九", "争议解决方式");
  clauseText(clauses.disputeResolution);

  section("十", "合同的生效和变更");
  clauseText(clauses.effectiveness);

  section("十一", "其他约定");
  clauseText(clauses.otherTerms);
  clauseText(`合同签订地：${meta.signingPlace || "以双方签署为准"}。`);
  clauseText(`本合同一式${meta.copies || "肆"}份，双方各持贰份，具有同等效力；合同附件经双方确认后作为本合同不可分割的组成部分，与本合同具有同等法律效力。`);

  section("", "签署栏");
  const half = (CONTENT_W - 12) / 2;
  table(
    ["甲方（盖章）", "乙方（盖章）"],
    [[
      `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
      `单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
    ]],
    [
      { width: half, size: 9, valignTop: true },
      { width: half, size: 9, valignTop: true },
    ],
  );
  y += 6;
  clauseText(`本合同依据报价单 ${doc.quoteNo}（版本 v${doc.revisionNo}）生成，合同编号 ${doc.contractNo}，当前状态：${doc.statusLabel}。`);

  // 附件一：采购订单
  endPage();
  newPage();
  text(MARGIN, y + 22, "附件一 · 采购订单", { size: 16, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 38, "本采购订单作为主协议附件，是主协议不可分割的一部分，采购订单经双方盖章后生效", { size: 7.5, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
  y += 54;
  section("一", "产品明细");
  const annual = doc.purchaseOrder.annualLines;
  table(
    ["序号", "产品类型", "服务的名称和描述", "数量", "单价（未税）", "单位", "总价（未税）", "备注"],
    annual.length
      ? annual.map((line, index) => [String(index + 1), line.productType, line.label, line.quantityText, line.unitPriceText, line.unitText, line.totalText, line.remark])
      : [["", "", "（本采购订单不包含年度订阅类产品）", "", "", "", "", ""]],
    [
      { width: 22, size: 7.5, align: "center", color: ZINC_500 },
      { width: 45, size: 8 },
      { width: 130, size: 8 },
      { width: 26, size: 8, align: "center" },
      { width: 48, size: 8, align: "right" },
      { width: 20, size: 8, align: "center" },
      { width: 50, size: 8, align: "right" },
      { width: CONTENT_W - 341, size: 7.5, color: ZINC_500 },
    ],
  );
  y += 3;
  table(
    ["项目", "内容"],
    [
      ["税率", doc.purchaseOrder.annualTotals.taxRateText],
      ["每年总价（未税）", doc.purchaseOrder.annualTotals.excludingTaxText],
      ["每年总价（含税）", doc.purchaseOrder.annualTotals.includingTaxText],
      ["年合计（未税）", doc.purchaseOrder.annualTotals.excludingTaxText],
      ["年合计（含税）", doc.purchaseOrder.annualTotals.includingTaxText],
    ],
    kvColumns,
  );

  section("二", "定制化服务");
  const custom = doc.purchaseOrder.customLines;
  table(
    ["序号", "服务的名称和描述", "数量（人天）", "单价（未税）", "总价（未税）", "税率"],
    custom.length
      ? custom.map((line, index) => [String(index + 1), line.label, line.quantityText, line.unitPriceText, line.totalText, line.taxRateText])
      : [["", "（本采购订单不包含定制化服务）", "", "", "", ""]],
    [
      { width: 22, size: 7.5, align: "center", color: ZINC_500 },
      { width: 180, size: 8 },
      { width: 40, size: 8, align: "center" },
      { width: 60, size: 8, align: "right" },
      { width: 80, size: 8, align: "right" },
      { width: CONTENT_W - 382, size: 8, align: "center" },
    ],
  );
  y += 3;
  table(
    ["项目", "内容"],
    [
      ["总价（未税）", doc.purchaseOrder.customTotals.excludingTaxText],
      ["税率", doc.purchaseOrder.customTotals.taxRateText],
      ["总价（含税）", doc.purchaseOrder.customTotals.includingTaxText],
    ],
    kvColumns,
  );

  section("三", "交付地点及信息");
  clauseText(doc.purchaseOrder.deliveryText);
  section("四", "其他");
  clauseText("1. 本采购订单一式二份，双方各执一份，具有同等法律效力。\n2. 本订单与主协议约定不一致的，以本订单约定为准。");

  y += 8;
  table(
    ["甲方（盖章）", "乙方（盖章）"],
    [[
      `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
      `单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`,
    ]],
    [
      { width: half, size: 9, valignTop: true },
      { width: half, size: 9, valignTop: true },
    ],
  );

  // 附件二：验收报告
  endPage();
  newPage();
  text(MARGIN, y + 22, "附件二 · 验收报告", { size: 16, bold: true, color: ZINC_900, align: "center", maxWidth: CONTENT_W });
  text(MARGIN, y + 38, "服务提供方与服务接受方依据本报告确认服务内容与验收结果", { size: 7.5, color: ZINC_400, align: "center", maxWidth: CONTENT_W });
  y += 54;
  const report = doc.acceptance;
  table(
    ["项目", "内容"],
    [
      ["合同名称", report.contractName],
      ["合同编号", report.contractNo],
      ["服务产品", report.serviceProduct],
      ["服务内容", report.serviceContent],
      ["验收结果", [report.resultText, report.remark].filter(Boolean).join("\n")],
    ],
    [
      { width: 90, size: 8.5, bold: true, shade: ZINC_50, color: ZINC_500 },
      { width: CONTENT_W - 90, size: 8.5, color: ZINC_700 },
    ],
  );
  y += 12;
  table(
    ["服务提供方（盖章）", "服务接受方（盖章）"],
    [[`签约代表：\n\n年    月    日`, `签约代表：\n\n年    月    日`]],
    [
      { width: half, size: 9, valignTop: true },
      { width: half, size: 9, valignTop: true },
    ],
  );

  endPage();

  return buildPdf(pages, {
    title: `服务销售合同 ${doc.contractNo}`,
    author: doc.vendor.name,
  });
}
