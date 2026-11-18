/**
 * 报价单 Word (.docx) 生成器（客户端）。
 *
 * 与 A4 / Excel / CSV 共用 clientQuoteLines 与 breakdownJson 的权威金额：
 * 只把已对外展示的明细、合计、条款写入 Word，不引入内部成本/毛利字段。
 * 不引入 docx 依赖：手写 OOXML + 复用 xlsx 的最小 ZIP 写入器，Word/WPS 均可打开。
 */
import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { clientQuoteLines, type ClientQuoteLine, type PresentationMode } from "@contracts/quoteExport";
import { formatCentsInChinese } from "@contracts/money";
import { formatDocDate } from "@/lib/quote";
import { createStoredZip } from "@/lib/xlsx/zipStore";
import { DEFAULT_SHEET_COMPANY, type SheetCompanyProfile } from "./quoteSheetCompany";
import { formatPercentValue, formatQuoteMoney } from "./quoteMoney";

type DocxQuote = {
  quoteNo: string;
  title: string;
  customerName: string;
  ownerName?: string | null;
  ownerUsername?: string | null;
  createdAt?: Date | string | number | null;
};

type DocxRevision = {
  revisionNo: number;
  priceBookVersion: number;
  breakdownJson: QuoteBreakdown;
};

type DocxCompany = Partial<SheetCompanyProfile> & { fullName: string };

const FONT = "Microsoft YaHei";
const CONTENT_WIDTH = 10318;
const COLS = [680, 5860, 1420, 1180, 1178];
const TEXT = "18181B";
const MUTED = "71717A";
const SOFT = "52525B";
const RULE = "D4D4D8";
const RED = "D00018";

/** OOXML 不允许的控制字符直接丢弃（Word 会提示文档损坏）。 */
function stripControl(value: string): string {
  return Array.from(value).filter(char => {
    const code = char.codePointAt(0) ?? 0;
    return !(code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31));
  }).join("");
}

function escapeXml(value: string): string {
  return stripControl(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type RunOptions = { bold?: boolean; size?: number; color?: string };

/** 字号单位为半点（9pt = 18）。换行转成 Word 的 w:br，保留段落内分行。 */
function run(text: string, options: RunOptions = {}): string {
  const size = options.size ?? 18;
  const props = [
    `<w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="宋体"/>`,
    options.bold ? "<w:b/>" : "",
    options.color ? `<w:color w:val="${options.color}"/>` : "",
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  ].join("");
  const pieces = text
    .split("\n")
    .map((piece, index) => `${index > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${escapeXml(piece)}</w:t>`)
    .join("");
  return `<w:r><w:rPr>${props}</w:rPr>${pieces}</w:r>`;
}

type ParagraphOptions = {
  align?: "left" | "center" | "right";
  before?: number;
  after?: number;
  line?: number;
  keepNext?: boolean;
  ruleBottom?: string;
  tabStop?: number;
};

function paragraph(content: string, options: ParagraphOptions = {}): string {
  // Word 对 pPr 子元素顺序敏感：keepNext → pBdr → tabs → spacing → jc。
  const props = [
    options.keepNext ? "<w:keepNext/>" : "",
    options.ruleBottom ? `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="${options.ruleBottom}"/></w:pBdr>` : "",
    options.tabStop ? `<w:tabs><w:tab w:val="right" w:pos="${options.tabStop}"/></w:tabs>` : "",
    `<w:spacing w:before="${options.before ?? 0}" w:after="${options.after ?? 0}" w:line="${options.line ?? 240}" w:lineRule="auto"/>`,
    options.align ? `<w:jc w:val="${options.align}"/>` : "",
  ].join("");
  return `<w:p><w:pPr>${props}</w:pPr>${content}</w:p>`;
}

const NO_BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map(side => `<w:${side} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`)
  .join("");

const CELL_BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${RULE}"/>`)
  .join("");

type CellOptions = { width?: number; shading?: string; valign?: "top" | "center" };

function cell(content: string, options: CellOptions = {}): string {
  const shading = options.shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${options.shading}"/>` : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${options.width ?? 0}" w:type="dxa"/>${shading}<w:vAlign w:val="${options.valign ?? "top"}"/></w:tcPr>${content}</w:tc>`;
}

type TableOptions = { widths: number[]; borders?: boolean; headerRow?: boolean };

function table(rows: string[], options: TableOptions): string {
  const grid = options.widths.map(width => `<w:gridCol w:w="${width}"/>`).join("");
  const borders = options.borders === false ? NO_BORDERS : CELL_BORDERS;
  // tblPr 子元素顺序：tblW → tblBorders → tblLayout → tblCellMar → tblLook。
  return `<w:tbl><w:tblPr><w:tblW w:w="${options.widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="20" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="20" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows.join("")}</w:tbl>`;
}

function row(cells: string[], header = false): string {
  return `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`;
}

function label(text: string): string {
  return paragraph(run(text, { size: 15, color: MUTED }), { after: 40 });
}

function metaTable(rows: Array<[string, string]>): string {
  return table(
    rows.map(([name, value]) =>
      row([
        cell(paragraph(run(name, { size: 15, color: MUTED }), { after: 30 }), { width: 1500 }),
        cell(paragraph(run(value, { size: 16, color: TEXT }), { align: "right", after: 30 }), { width: 3518 }),
      ])
    ),
    { widths: [1500, 3518], borders: false }
  );
}

function taxRateLabel(taxCents: number, subtotalCents: number): string {
  if (subtotalCents <= 0 || taxCents <= 0) return "";
  return formatPercentValue((taxCents / subtotalCents) * 100);
}

function unitPriceText(line: ClientQuoteLine): string {
  if (line.informational || line.quantity <= 0) return "—";
  return formatQuoteMoney(Math.round(line.amountCents / line.quantity));
}

/** 明细第二行小字只取该条目的交付说明；没有说明就不显示，不暴露内部成本分类。 */
function deliverableNote(breakdown: QuoteBreakdown, line: ClientQuoteLine): string | null {
  const mixedItems = breakdown.config.mode === "project" ? breakdown.config.mixedItems ?? [] : [];
  const itemId = line.sourceItemId ?? (line.key.startsWith("mixed-") ? line.key.slice("mixed-".length) : null);
  if (!itemId) return null;
  const note = mixedItems.find(item => item.id === itemId)?.note?.trim();
  return note || null;
}

function amountLine(name: string, value: string, options: { strong?: boolean } = {}): string {
  return paragraph(
    run(name, { size: 16, color: options.strong ? TEXT : SOFT }) + "<w:r><w:tab/></w:r>" + run(value, { size: options.strong ? 18 : 16, bold: options.strong, color: TEXT }),
    { tabStop: 5400, after: 60 }
  );
}

/**
 * 构建报价单 .docx。金额全部取自传入门槛更高的 breakdown 快照，与 A4/Excel 同源。
 */
export function buildQuoteDocx(
  quote: DocxQuote,
  revision: DocxRevision | null,
  presentation: QuotePresentation | null,
  mode: PresentationMode,
  company: DocxCompany = { fullName: DEFAULT_SHEET_COMPANY.fullName }
): Blob {
  if (!revision) throw new Error("报价单尚未生成明细，无法导出 Word。");
  const breakdown = revision.breakdownJson;
  const totals = breakdown.totals;
  const lines = clientQuoteLines(breakdown, mode).filter(line => line.category !== "tax");
  const isProject = breakdown.config.mode === "project";
  const owner = quote.ownerName || quote.ownerUsername || "-";
  const fullName = company.fullName || DEFAULT_SHEET_COMPANY.fullName;
  const website = (company.website ?? "").trim();
  const ownerPhone = presentation?.ownerPhone || company.defaultOwnerPhone || "";
  const ownerEmail = presentation?.ownerEmail || company.defaultOwnerEmail || "";
  const contact = [presentation?.contactName, presentation?.contactPhone].filter(Boolean).join(" · ");
  const quoteTypeLabel = isProject ? "交付服务报价" : "产品订阅报价";
  const priceBookVersion = breakdown.priceBookVersion ?? revision.priceBookVersion;
  const taxMode = breakdown.config.taxMode === "inclusive" ? "含税价" : "未税价";
  const taxLabel = totals ? taxRateLabel(totals.taxCents, totals.subtotalCents) : "";

  const metaRows: Array<[string, string]> = [
    ["报价单号", quote.quoteNo],
    ["报价版本", `v${revision.revisionNo}`],
    ["出具日期", formatDocDate(quote.createdAt)],
    ...(presentation?.validUntil ? [["报价有效期至", presentation.validUntil] as [string, string]] : []),
    ["负责人", owner],
    ...(ownerPhone ? [["负责人电话", ownerPhone] as [string, string]] : []),
    ...(ownerEmail ? [["负责人邮箱", ownerEmail] as [string, string]] : []),
    ...(contact ? [["联系人", contact] as [string, string]] : []),
    ...(presentation?.contactEmail ? [["联系邮箱", presentation.contactEmail] as [string, string]] : []),
  ];

  const headerTable = table(
    [
      row([
        cell(
          [
            label("致 / TO"),
            paragraph(run(quote.customerName, { size: 24, bold: true, color: TEXT }), { after: 160 }),
            label("项目名称 / SUBJECT"),
            paragraph(run(quote.title, { size: 20, color: "27272A" }), { after: 0 }),
          ].join(""),
          { width: 5300 }
        ),
        cell(metaTable(metaRows), { width: 5018 }),
      ]),
    ],
    { widths: [5300, 5018], borders: false }
  );

  const detailHeading = table(
    [
      row([
        cell(paragraph(run("报价明细", { size: 22, bold: true, color: TEXT }), { after: 40 }), { width: 5000 }),
        cell(
          paragraph(run(`${quoteTypeLabel} · 价目表 v${priceBookVersion} · ${taxMode}`, { size: 15, color: MUTED }), { align: "right", after: 40 }),
          { width: 5318 }
        ),
      ]),
    ],
    { widths: [5000, 5318], borders: false }
  );

  const lineRows: string[] = [
    row(
      [
        cell(paragraph(run("No.", { size: 15, bold: true, color: SOFT })), { width: COLS[0], shading: "F4F4F5", valign: "center" }),
        cell(paragraph(run("项目 / 交付内容", { size: 15, bold: true, color: SOFT })), { width: COLS[1], shading: "F4F4F5", valign: "center" }),
        cell(paragraph(run("数量", { size: 15, bold: true, color: SOFT }), { align: "right" }), { width: COLS[2], shading: "F4F4F5", valign: "center" }),
        cell(paragraph(run("单价", { size: 15, bold: true, color: SOFT }), { align: "right" }), { width: COLS[3], shading: "F4F4F5", valign: "center" }),
        cell(paragraph(run("金额", { size: 15, bold: true, color: SOFT }), { align: "right" }), { width: COLS[4], shading: "F4F4F5", valign: "center" }),
      ],
      true
    ),
  ];

  if (lines.length === 0) {
    lineRows.push(
      row([
        cell(
          paragraph(run("该版本还没有可展示的明细。", { size: 18, color: MUTED }), { align: "center", before: 120, after: 120 }),
          { width: CONTENT_WIDTH }
        ),
      ])
    );
  } else {
    lines.forEach((line, index) => {
      const note = deliverableNote(breakdown, line);
      const itemParagraphs = [
        paragraph(run(line.label, { size: 18, color: TEXT }), { after: 0 }),
        ...(note ? [paragraph(run(`${note}${line.informational ? " · 仅说明，不计入合计" : ""}`, { size: 15, color: MUTED }), { after: 0 })] : []),
        ...(presentation?.showLineExplanations && line.explanation ? [paragraph(run(`计价依据：${line.explanation}`, { size: 15, color: MUTED }), { after: 0 })] : []),
      ].join("");
      lineRows.push(
        row([
          cell(paragraph(run(String(index + 1).padStart(2, "0"), { size: 15, color: MUTED }), { before: 20, after: 20 }), { width: COLS[0] }),
          cell(itemParagraphs, { width: COLS[1] }),
          cell(paragraph(run(line.workload, { size: 16, color: SOFT }), { align: "right", before: 20, after: 20 }), { width: COLS[2] }),
          cell(paragraph(run(unitPriceText(line), { size: 16, color: SOFT }), { align: "right", before: 20, after: 20 }), { width: COLS[3] }),
          cell(paragraph(run(formatQuoteMoney(line.amountCents), { size: 16, bold: true, color: TEXT }), { align: "right", before: 20, after: 20 }), { width: COLS[4] }),
        ])
      );
    });
  }

  const linesTable = table(lineRows, { widths: COLS });

  const totalsLeft = isProject
    ? [
        amountLine("未税小计", formatQuoteMoney(totals.subtotalCents)),
        amountLine("折扣合计", formatQuoteMoney(totals.discountCents > 0 ? -totals.discountCents : 0)),
        amountLine(`${breakdown.config.taxMode === "inclusive" ? "其中税额" : "增值税"}${taxLabel ? `（${taxLabel}）` : ""}`, formatQuoteMoney(totals.taxCents), { strong: true }),
      ].join("")
    : [
        amountLine("订阅费原价", formatQuoteMoney(totals.recurringGrossCents)),
        amountLine("一次性费用", formatQuoteMoney(totals.oneTimeGrossCents)),
        amountLine("未税小计", formatQuoteMoney(totals.subtotalCents)),
        amountLine("折扣合计", formatQuoteMoney(totals.discountCents > 0 ? -totals.discountCents : 0)),
        amountLine(`${breakdown.config.taxMode === "inclusive" ? "其中税额" : "增值税"}${taxLabel ? `（${taxLabel}）` : ""}`, formatQuoteMoney(totals.taxCents), { strong: true }),
      ].join("");

  const totalsRight = [
    paragraph(run("价税合计 / TOTAL", { size: 15, color: MUTED }), { after: 60 }),
    paragraph(run(formatQuoteMoney(totals.totalCents), { size: 30, bold: true, color: TEXT }), { align: "right", after: 80 }),
    paragraph(run(`人民币大写：${formatCentsInChinese(totals.totalCents)}`, { size: 15, color: SOFT }), { align: "right", after: 0 }),
  ].join("");

  const totalsTable = table(
    [
      row([
        cell(totalsLeft, { width: 5675, shading: "FAFAFA" }),
        cell(totalsRight, { width: 4643, shading: "FDF0F2" }),
      ]),
    ],
    { widths: [5675, 4643] }
  );

  const terms = [
    ...(presentation?.deliveryScope ? [label("交付范围 / SCOPE"), paragraph(run(presentation.deliveryScope, { size: 17, color: "3F3F46" }), { after: 120 })].join("") : []),
    ...(presentation?.paymentTerms ? [label("付款条款 / TERMS"), paragraph(run(presentation.paymentTerms, { size: 17, color: "3F3F46" }), { after: 120 })].join("") : []),
    ...(presentation?.notes ? [label("备注 / NOTES"), paragraph(run(presentation.notes, { size: 17, color: "3F3F46" }), { after: 120 })].join("") : []),
  ].join("");

  const footer = [
    paragraph(run(fullName, { size: 15, color: MUTED }), { ruleBottom: RULE, before: 80, after: 30 }),
    paragraph(run([website, `${quote.quoteNo} · 本报价单由报价系统按价目表自动计算生成`].filter(Boolean).join(" · "), { size: 14, color: MUTED }), { after: 0 }),
  ].join("");

  const body = [
    paragraph(run("报价单", { size: 40, bold: true, color: TEXT }), { align: "center", after: 20 }),
    paragraph(run("QUOTATION · 商业报价", { size: 15, color: MUTED }), { align: "center", after: 80 }),
    paragraph("", { ruleBottom: RED, after: 120 }),
    headerTable,
    paragraph("", { after: 120 }),
    detailHeading,
    linesTable,
    paragraph("", { after: 120 }),
    totalsTable,
    terms,
    footer,
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="794" w:bottom="794" w:left="794" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`,
  ].join("");

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const relationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const encoder = new TextEncoder();
  const zip = createStoredZip([
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "_rels/.rels", data: encoder.encode(relationships) },
    { name: "word/document.xml", data: encoder.encode(documentXml) },
  ]);
  return new Blob([zip.buffer as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}
