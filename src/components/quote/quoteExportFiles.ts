import type { QuoteBreakdown, QuotePresentation } from "@contracts/quote";
import { clientQuoteLines, type PresentationMode } from "@contracts/quoteExport";
import { formatCentsInChinese } from "@contracts/money";
import { DEFAULT_SHEET_COMPANY, type SheetCompanyProfile } from "./quoteSheetCompany";
import { serializeXlsx, type XlsxCell, type XlsxCellStyle, type XlsxImage, type XlsxSheetSpec } from "@/lib/xlsx/workbook";

/**
 * 报价单多格式导出：xlsx（带品牌抬头与打印版式）、PNG 封面、HTML 自包含。
 * 金额与页内一致：所有数字来自 breakdownJson（服务端权威计算），前端不自造算法。
 *
 * Excel 逐单元格样式由 src/lib/xlsx 手写 OOXML（SheetJS 社区版写入会丢样式）。
 * 版式对齐 A4 报价单：双 logo 抬头、致客户/项目信息、5 列明细（数量口径同 A4）、
 * 红色合计区 + 人民币大写、商务条款与页码页脚（报价单不含签署区）；A4 纵向、按一页宽缩放。
 */

type ExportQuote = {
  quoteNo: string;
  title: string;
  customerName: string;
  ownerName?: string | null;
  createdAt?: unknown;
  /** 当前导出修订号；缺省显示 v1 */
  revisionNo?: number;
};

type ExportCompany = Partial<SheetCompanyProfile> & { fullName: string };

/** 品牌与中性色（ARGB）。 */
const RED = "FFD00018";
const RED_DARK = "FFA30C1C";
const RED_SOFT = "FFFDF0F2";
const ZINC_900 = "FF18181B";
const ZINC_800 = "FF27272A";
const ZINC_700 = "FF3F3F46";
const ZINC_600 = "FF52525B";
const ZINC_500 = "FF71717A";
const ZINC_400 = "FFA1A1AA";
const ZINC_300 = "FFD4D4D8";
const ZINC_200 = "FFE4E4E7";
const ZINC_100 = "FFF4F4F5";
const ZINC_50 = "FFFAFAFA";

const FONT = "微软雅黑";
const MONEY_FMT = "#,##0.00";

/** 明细表格列宽（Excel 字符宽度）：5 列对齐 A4，不把内部分类/超长说明塞进客户单据。 */
const COLS = { index: 5, title: 52, workload: 20, unit: 15, amount: 17 };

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

function isoDate(createdAt: unknown): string {
  const date = new Date(createdAt as string | number | Date);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function text(value: string | null | undefined, fallback = "—"): string {
  const trimmed = (value ?? "").trim();
  return trimmed || fallback;
}

function joinContact(parts: Array<string | null | undefined>): string {
  return parts.map(part => (part ?? "").trim()).filter(Boolean).join(" · ");
}

/** 估算中/西文混排显示宽度（中日韩全角按 2 个字符宽）。 */
function displayUnits(value: string): number {
  return Array.from(value).reduce((sum, char) => {
    return sum + (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(char) ? 2 : 1);
  }, 0);
}

/** 按列宽估算换行数（列宽为 Excel 字符宽度，字号越小可容纳越多字符）。 */
function lineCount(value: string, widthChars: number, fontPt: number): number {
  if (!value) return 1;
  const capacity = Math.max(6, widthChars * (11 / fontPt) * 0.92);
  return value.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(displayUnits(line) / capacity)), 0);
}

function font(size: number, color: string = ZINC_900, bold = false, italic = false): XlsxCellStyle["font"] {
  return { name: FONT, size, color, bold, italic };
}

const STYLE = {
  logoFallback: { font: font(12, RED, true), align: "left", vAlign: "middle" } as XlsxCellStyle,
  docTitle: { font: font(22, RED, true), align: "right", vAlign: "middle" } as XlsxCellStyle,
  docSub: { font: font(8, ZINC_400), align: "right", vAlign: "middle" } as XlsxCellStyle,
  brandLine: { font: font(8.5, ZINC_500), align: "left", vAlign: "middle" } as XlsxCellStyle,
  label: { font: font(8, ZINC_500), align: "left", vAlign: "middle" } as XlsxCellStyle,
  customer: { font: font(15, ZINC_900, true), align: "left", vAlign: "middle", wrap: true } as XlsxCellStyle,
  subject: { font: font(10.5, ZINC_800, true), align: "left", vAlign: "middle", wrap: true } as XlsxCellStyle,
  metaLabel: { font: font(8.5, ZINC_500), align: "left", vAlign: "middle" } as XlsxCellStyle,
  metaValue: { font: font(9, ZINC_800), align: "right", vAlign: "middle" } as XlsxCellStyle,
  metaValueLeft: { font: font(9, ZINC_800), align: "left", vAlign: "middle", wrap: true } as XlsxCellStyle,
  metaValueWrap: { font: font(9, ZINC_800), align: "right", vAlign: "middle", wrap: true } as XlsxCellStyle,
  sectionTitle: { font: font(11, ZINC_900, true), align: "left", vAlign: "middle" } as XlsxCellStyle,
  sectionNote: { font: font(8, ZINC_500), align: "right", vAlign: "middle" } as XlsxCellStyle,
  rule: { border: { style: "thick", color: RED, bottom: true } } as XlsxCellStyle,
  tableHead: { font: font(8.5, ZINC_600, true), fill: ZINC_100, border: { style: "thin", color: ZINC_300, top: true, bottom: true } } as XlsxCellStyle,
  cellIndex: { font: font(8.5, ZINC_400), align: "center", vAlign: "top", border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellTitle: { font: font(9.5, ZINC_900), align: "left", vAlign: "top", wrap: true, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellWorkload: { font: font(9, ZINC_600), align: "right", vAlign: "top", wrap: true, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellUnit: { font: font(9, ZINC_600), align: "right", vAlign: "top", numFmt: MONEY_FMT, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellAmount: { font: font(9.5, ZINC_900, true), align: "right", vAlign: "top", numFmt: MONEY_FMT, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellTitleMuted: { font: font(9, ZINC_500, false, true), align: "left", vAlign: "top", wrap: true, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellWorkloadMuted: { font: font(9, ZINC_400, false, true), align: "right", vAlign: "top", wrap: true, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  cellAmountMuted: { font: font(9, ZINC_400, false, true), align: "right", vAlign: "top", numFmt: MONEY_FMT, border: { style: "thin", color: ZINC_200, bottom: true } } as XlsxCellStyle,
  totalLabel: { font: font(9.5, ZINC_600), align: "right", vAlign: "middle" } as XlsxCellStyle,
  totalLabelRule: { font: font(9.5, ZINC_600), align: "right", vAlign: "middle", border: { style: "thin", color: ZINC_200, top: true } } as XlsxCellStyle,
  totalValue: { font: font(10, ZINC_800, true), align: "right", vAlign: "middle", numFmt: MONEY_FMT } as XlsxCellStyle,
  discountZero: { font: font(10, ZINC_400, true), align: "right", vAlign: "middle", numFmt: MONEY_FMT } as XlsxCellStyle,
  grandLabel: { font: font(11, RED_DARK, true), align: "right", vAlign: "middle", fill: RED_SOFT, border: { style: "medium", color: RED, top: true, bottom: true } } as XlsxCellStyle,
  grandHint: { font: font(8, RED_DARK), align: "right", vAlign: "middle", fill: RED_SOFT, border: { style: "medium", color: RED, top: true, bottom: true } } as XlsxCellStyle,
  grandValue: { font: font(15, RED_DARK, true), align: "right", vAlign: "middle", numFmt: MONEY_FMT, fill: RED_SOFT, border: { style: "medium", color: RED, top: true, bottom: true } } as XlsxCellStyle,
  grandFill: { fill: RED_SOFT, border: { style: "medium", color: RED, top: true, bottom: true } } as XlsxCellStyle,
  uppercaseLabel: { font: font(9, ZINC_700, true), align: "right", vAlign: "middle", fill: ZINC_50, border: { style: "thick", color: RED, left: true } } as XlsxCellStyle,
  uppercaseLabelPlain: { font: font(9, ZINC_700, true), align: "right", vAlign: "middle", fill: ZINC_50 } as XlsxCellStyle,
  uppercaseValue: { font: font(9.5, ZINC_700), align: "left", vAlign: "middle", wrap: true, fill: ZINC_50 } as XlsxCellStyle,
  termTitle: { font: font(8.5, ZINC_600, true), align: "left", vAlign: "middle" } as XlsxCellStyle,
  termValue: { font: font(9, ZINC_700), align: "left", vAlign: "top", wrap: true } as XlsxCellStyle,
  footer: { font: font(8, ZINC_400), align: "center", vAlign: "middle", border: { style: "thin", color: ZINC_200, top: true } } as XlsxCellStyle,
  spacer: {} as XlsxCellStyle,
};

function columnLetter(index: number): string {
  let value = index + 1;
  let letters = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

type MergePair = [number, number];

type RowBuilder = {
  rows: XlsxSheetSpec["rows"];
  merges: string[];
  add: (height: number | undefined, cells: XlsxCell[], merges?: MergePair[] | MergePair) => number;
};

function createRowBuilder(): RowBuilder {
  const rows: XlsxSheetSpec["rows"] = [];
  const merges: string[] = [];
  return {
    rows,
    merges,
    add(height, cells, mergePairs = []) {
      rows.push({ height, cells });
      const rowNumber = rows.length;
      const pairs: MergePair[] = mergePairs.length === 0
        ? []
        : Array.isArray(mergePairs[0])
          ? (mergePairs as MergePair[])
          : [mergePairs as MergePair];
      for (const [from, to] of pairs) {
        if (from === to) continue;
        merges.push(`${columnLetter(from)}${rowNumber}:${columnLetter(to)}${rowNumber}`);
      }
      return rowNumber;
    },
  };
}

/** 补齐到五列：未给出的列用空格样式（保证合并区边框与底纹连续）。 */
function five(values: Array<XlsxCell | null>, padStyle: XlsxCellStyle = STYLE.spacer): XlsxCell[] {
  return [0, 1, 2, 3, 4].map(index => values[index] ?? { v: null, s: padStyle });
}

/**
 * 构建报价单工作簿模型（未序列化）：调用方再经 quoteWorkbookToArrayBuffer
 * 加载品牌图并输出 xlsx 字节。
 */
export function buildQuoteWorkbook(
  quote: ExportQuote,
  breakdown: QuoteBreakdown,
  presentation: QuotePresentation | null,
  mode: PresentationMode,
  company: ExportCompany = { fullName: DEFAULT_SHEET_COMPANY.fullName }
): XlsxSheetSpec {
  const lines = clientQuoteLines(breakdown, mode).filter(line => line.category !== "tax");
  const totals = breakdown.totals;
  const isProject = breakdown.config.mode === "project";
  const companyFullName = text(company.fullName, DEFAULT_SHEET_COMPANY.fullName);
  const website = (company.website ?? "").trim();
  const owner = text(quote.ownerName, "—");
  const ownerPhone = joinContact([presentation?.ownerPhone, company.defaultOwnerPhone]);
  const ownerEmail = joinContact([presentation?.ownerEmail, company.defaultOwnerEmail]);
  const contact = joinContact([presentation?.contactName, presentation?.contactPhone, presentation?.contactEmail]);
  const taxMode = breakdown.config.taxMode === "inclusive" ? "含税价" : "未税价";
  const modeLabel = mode === "man_day" ? "按人天明细" : "按模块打包";
  const customer = text(quote.customerName);
  const subject = text(quote.title);
  const leftWidth = COLS.index + COLS.title;

  const builder = createRowBuilder();
  const { add } = builder;

  // ── 抬头：双 logo（图片由序列化阶段插入；失败时保留文字品牌） ──
  add(44, five([
    { v: "神州数码 | 神州鲲泰", s: STYLE.logoFallback },
    null,
    null,
    { v: "报价单", s: STYLE.docTitle },
    null,
  ]), [[0, 1], [3, 4]]);
  add(16, five([
    { v: companyFullName, s: STYLE.brandLine },
    null,
    null,
    { v: "QUOTATION · 商业报价", s: STYLE.docSub },
    null,
  ]), [[0, 1], [3, 4]]);
  add(7, five([0, 1, 2, 3, 4].map(() => ({ v: null, s: STYLE.rule }))));

  // ── 致客户 + 项目 + 元信息（左 3 组 / 右 6 行） ──
  const customerRowHeight = Math.max(28, lineCount(customer, leftWidth, 15) * 20 + 8);
  const subjectRowHeight = Math.max(28, lineCount(subject, leftWidth, 10.5) * 15 + 8);
  add(16, five([
    { v: "致 / TO", s: STYLE.label },
    { v: null, s: STYLE.customer },
    { v: "报价单号 / NO.", s: STYLE.metaLabel },
    { v: quote.quoteNo, s: STYLE.metaValue },
    null,
  ]), [[3, 4]]);
  add(customerRowHeight, five([
    { v: customer, s: STYLE.customer },
    null,
    { v: "报价版本 / REV.", s: STYLE.metaLabel },
    { v: `v${quote.revisionNo ?? 1}`, s: STYLE.metaValue },
    null,
  ]), [[0, 1], [3, 4]]);
  add(14, five([
    { v: "项目名称 / SUBJECT", s: STYLE.label },
    { v: null, s: STYLE.subject },
    { v: "出具日期 / DATE", s: STYLE.metaLabel },
    { v: docDate(quote.createdAt), s: STYLE.metaValue },
    null,
  ]), [[0, 1], [3, 4]]);
  add(subjectRowHeight, five([
    { v: subject, s: STYLE.subject },
    null,
    { v: "报价有效期至 / VALID", s: STYLE.metaLabel },
    { v: text(presentation?.validUntil), s: STYLE.metaValue },
    null,
  ]), [[0, 1], [3, 4]]);
  add(14, five([
    { v: "联系人 / CONTACT", s: STYLE.label },
    { v: null, s: STYLE.metaValueLeft },
    { v: "负责人 / OWNER", s: STYLE.metaLabel },
    { v: owner, s: STYLE.metaValue },
    null,
  ]), [[0, 1], [3, 4]]);
  const ownerContact = joinContact([ownerPhone, ownerEmail]) || "—";
  const contactRowHeight = Math.max(
    18,
    lineCount(contact || "—", leftWidth, 9) * 13 + 6,
    lineCount(ownerContact, COLS.unit + COLS.amount, 9) * 13 + 6
  );
  add(contactRowHeight, five([
    { v: contact || "—", s: STYLE.metaValueLeft },
    null,
    { v: "负责人联系方式", s: STYLE.metaLabel },
    { v: ownerContact, s: STYLE.metaValueWrap },
    null,
  ]), [[0, 1], [3, 4]]);
  add(10, five([]));

  // ── 明细小标题 ──
  add(22, five([
    { v: "报价明细 / QUOTATION DETAILS", s: STYLE.sectionTitle },
    null,
    { v: `${modeLabel} · 价目表 v${breakdown.priceBookVersion} · ${taxMode} · 人民币元`, s: STYLE.sectionNote },
    null,
    null,
  ]), [[0, 1], [2, 4]]);

  // ── 明细表头（5 列，对齐 A4：不含内部成本分类） ──
  const headerRow = add(26, [
    { v: "No.", s: { ...STYLE.tableHead, align: "center" } },
    { v: "项目 / 交付内容", s: STYLE.tableHead },
    { v: "工作量", s: { ...STYLE.tableHead, align: "right" } },
    { v: "单价（元）", s: { ...STYLE.tableHead, align: "right" } },
    { v: "金额（元）", s: { ...STYLE.tableHead, align: "right" } },
  ]);

  // ── 明细数据行 ──
  for (const [index, line] of lines.entries()) {
    const titleLines = lineCount(line.label, COLS.title, 9.5);
    const workloadLines = lineCount(line.workload, COLS.workload, 9);
    const height = Math.max(24, Math.max(titleLines * 14, workloadLines * 13.5) + 10);
    const bandFill = index % 2 === 1 ? ZINC_50 : undefined;
    const informational = Boolean(line.informational);
    const titleStyle: XlsxCellStyle = {
      ...(informational ? STYLE.cellTitleMuted : STYLE.cellTitle),
      ...(bandFill ? { fill: bandFill } : {}),
    };
    const workloadStyle: XlsxCellStyle = {
      ...(informational ? STYLE.cellWorkloadMuted : STYLE.cellWorkload),
      ...(bandFill ? { fill: bandFill } : {}),
    };
    const unitStyle: XlsxCellStyle = { ...STYLE.cellUnit, ...(bandFill ? { fill: bandFill } : {}) };
    const amountStyle: XlsxCellStyle = {
      ...(informational ? STYLE.cellAmountMuted : STYLE.cellAmount),
      ...(bandFill ? { fill: bandFill } : {}),
    };
    const indexStyle: XlsxCellStyle = { ...STYLE.cellIndex, ...(bandFill ? { fill: bandFill } : {}) };
    add(height, [
      { v: String(index + 1).padStart(2, "0"), s: indexStyle },
      { v: line.label, s: titleStyle },
      { v: line.workload, s: workloadStyle },
      { v: informational || line.quantity <= 0 ? "—" : round2(yuan(line.amountCents) / line.quantity), s: unitStyle },
      { v: yuan(line.amountCents), s: amountStyle },
    ]);
  }
  add(8, five([]));

  // ── 合计区（标签合并 A:D，金额落 E） ──
  const addTotalRow = (height: number, label: string, labelStyle: XlsxCellStyle, value: number, valueStyle: XlsxCellStyle) =>
    add(height, five([
      { v: label, s: labelStyle },
      { v: null, s: labelStyle },
      { v: null, s: labelStyle },
      { v: null, s: labelStyle },
      { v: value, s: valueStyle },
    ]), [0, 3]);
  if (!isProject) {
    addTotalRow(22, "订阅费原价", STYLE.totalLabel, yuan(totals.recurringGrossCents), STYLE.totalValue);
    addTotalRow(20, "一次性费用", STYLE.totalLabel, yuan(totals.oneTimeGrossCents), STYLE.totalValue);
  }
  const subtotalRow = addTotalRow(22, "未税小计", STYLE.totalLabelRule, yuan(totals.subtotalCents), STYLE.totalValue);
  const discountRow = addTotalRow(
    20,
    "折扣合计",
    STYLE.totalLabel,
    -yuan(totals.discountCents),
    totals.discountCents ? STYLE.totalValue : STYLE.discountZero
  );
  const taxRow = addTotalRow(
    20,
    breakdown.config.taxMode === "inclusive" ? "其中税额（含税）" : "增值税",
    STYLE.totalLabel,
    yuan(totals.taxCents),
    STYLE.totalValue
  );
  const totalRow = add(36, five([
    { v: "价税合计 / TOTAL", s: STYLE.grandLabel },
    { v: null, s: STYLE.grandFill },
    { v: null, s: STYLE.grandFill },
    { v: "含税总价", s: STYLE.grandHint },
    { v: yuan(totals.totalCents), s: STYLE.grandValue },
  ], STYLE.grandFill), [0, 2]);
  add(30, five([
    { v: "人民币大写", s: STYLE.uppercaseLabel },
    { v: null, s: STYLE.uppercaseLabelPlain },
    { v: formatCentsInChinese(totals.totalCents), s: STYLE.uppercaseValue },
    null,
    null,
  ], STYLE.uppercaseValue), [[0, 1], [2, 4]]);

  // ── 商务条款：标题行 + 每项（标签行 / 全宽正文行） ──
  const terms: { label: string; value: string }[] = [];
  if (presentation?.deliveryScope) terms.push({ label: "交付范围", value: presentation.deliveryScope });
  if (presentation?.paymentTerms) terms.push({ label: "付款条款", value: presentation.paymentTerms });
  if (presentation?.notes) terms.push({ label: "客户备注", value: presentation.notes });
  terms.push({
    label: "报价说明",
    value: "本报价单价格以人民币计，金额口径见明细与合计区；未列明的服务与硬件不在报价范围内。报价有效期以单据载明日期为准，逾期需重新确认；最终以双方签署的合同为准。",
  });
  add(10, five([]));
  add(22, five([
    { v: "商务条款 / TERMS", s: STYLE.sectionTitle },
    null,
    null,
    null,
    null,
  ]), [0, 4]);
  const termWidth = COLS.index + COLS.title + COLS.workload + COLS.unit + COLS.amount;
  for (const term of terms) {
    add(16, five([
      { v: term.label, s: STYLE.termTitle },
      null,
      null,
      null,
      null,
    ]), [0, 4]);
    const valueLines = lineCount(term.value, termWidth, 9);
    add(Math.max(18, valueLines * 13.5 + 8), five([
      { v: term.value, s: STYLE.termValue },
      null,
      null,
      null,
      null,
    ], STYLE.termValue), [0, 4]);
  }

  // 报价单不设签署区：签署在报价确认单/合同完成。条款后留一行间距，直接接页脚。
  add(14, five([]));

  // ── 页脚 ──
  add(22, five([
    { v: `${companyFullName}${website ? ` · ${website}` : ""} · 报价单号 ${quote.quoteNo}`, s: STYLE.footer },
    null,
    null,
    null,
    null,
  ], STYLE.footer), [0, 4]);

  const totalCell = builder.rows[totalRow - 1].cells[4];
  totalCell.f = `ROUND(E${subtotalRow}+E${discountRow}${breakdown.config.taxMode === "exclusive" ? `+E${taxRow}` : ""},2)`;

  return {
    sheetName: "报价单",
    columns: [COLS.index, COLS.title, COLS.workload, COLS.unit, COLS.amount],
    rows: builder.rows,
    merges: builder.merges,
    printTitleRows: `$1:$${headerRow}`,
    freezeRows: headerRow,
    tabColor: RED,
    title: `报价单 ${quote.quoteNo} - ${quote.title}`,
    subject: `致 ${quote.customerName}`,
    creator: companyFullName,
    createdAt: isoDate(quote.createdAt),
    footer: { left: companyFullName, center: "第 &P 页 / 共 &N 页", right: `报价单号 ${quote.quoteNo}` },
  };
}

// ── 品牌 logo：运行时同源拉取并缓存；失败则保留文字品牌抬头 ──

const EMU_PER_CM = 360000;
const EMU_PER_PT = 12700;
type BrandLogo = { url: string; heightCm: number; gapAfterCm: number; name: string };
const BRAND_LOGOS: BrandLogo[] = [
  { url: "/brand/digital-china.png", heightCm: 0.85, gapAfterCm: 0.38, name: "digital-china.png" },
  { url: "/brand/kuntai-wordmark.png", heightCm: 0.68, gapAfterCm: 0.3, name: "kuntai-wordmark.png" },
  { url: "/brand/kuntai-chinese.png", heightCm: 0.52, gapAfterCm: 0, name: "kuntai-chinese.png" },
];

type LogoBytes = { data: Uint8Array; pixelWidth: number; pixelHeight: number };

let brandCache: Promise<LogoBytes[] | null> | null = null;

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  // PNG 签名 8 字节后是 IHDR：宽高各 4 字节大端
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

async function fetchLogo(logo: BrandLogo): Promise<LogoBytes | null> {
  try {
    const response = await fetch(logo.url);
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const size = pngSize(bytes);
    if (!size || !size.width || !size.height) return null;
    return { data: bytes, pixelWidth: size.width, pixelHeight: size.height };
  } catch {
    return null;
  }
}

function loadBrandLogos(): Promise<LogoBytes[] | null> {
  brandCache ??= Promise.all(BRAND_LOGOS.map(fetchLogo)).then(results => {
    if (results.some(result => result === null)) return null;
    return results as LogoBytes[];
  });
  return brandCache;
}

/** 按 0.1cm 级间距从左到右排进第 1 行（高 44pt），垂直居中。 */
function placeBrandLogos(logos: LogoBytes[]): XlsxImage[] {
  const rowHeightEmu = 44 * EMU_PER_PT;
  let cursor = 0;
  const images: XlsxImage[] = [];
  for (const [index, logo] of logos.entries()) {
    const spec = BRAND_LOGOS[index];
    const heightEmu = Math.round(spec.heightCm * EMU_PER_CM);
    const widthEmu = Math.round(heightEmu * (logo.pixelWidth / logo.pixelHeight));
    const offsetY = Math.max(0, Math.round((rowHeightEmu - heightEmu) / 2));
    images.push({
      data: logo.data,
      pixelWidth: logo.pixelWidth,
      pixelHeight: logo.pixelHeight,
      col: 0,
      row: 0,
      offsetXEmu: cursor,
      offsetYEmu: offsetY,
      widthEmu,
      heightEmu,
      name: spec.name,
    });
    cursor += widthEmu + Math.round(spec.gapAfterCm * EMU_PER_CM);
  }
  return images;
}

/** 把三张 logo 合成为一张透明底 PNG，避免部分 Excel/WPS 对多图 colOff 定位不一致导致重叠。 */
function loadLogoImage(bytes: Uint8Array): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const url = URL.createObjectURL(new Blob([buffer], { type: "image/png" }));
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("logo 解码失败"));
    };
    image.src = url;
  });
}

async function composeLogoStrip(logos: LogoBytes[]): Promise<LogoBytes | null> {
  if (typeof document === "undefined") return null;
  try {
    // 3 倍像素密度：0.85cm 高的 logo 在打印时仍有足够清晰度
    const scale = 3;
    const dpi = 96;
    const heights = BRAND_LOGOS.map(spec => (spec.heightCm / 2.54) * dpi * scale);
    const widths = heights.map((height, index) => height * (logos[index].pixelWidth / logos[index].pixelHeight));
    const gaps = BRAND_LOGOS.map(spec => (spec.gapAfterCm / 2.54) * dpi * scale);
    const totalWidth = widths.reduce((sum, width, index) => sum + width + (index < widths.length - 1 ? gaps[index] : 0), 0);
    const maxHeight = Math.max(...heights);
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(totalWidth);
    canvas.height = Math.ceil(maxHeight);
    const context = canvas.getContext("2d");
    if (!context) return null;
    const images = await Promise.all(logos.map(logo => loadLogoImage(logo.data)));
    let cursor = 0;
    for (const [index, image] of images.entries()) {
      context.drawImage(image, cursor, (maxHeight - heights[index]) / 2, widths[index], heights[index]);
      cursor += widths[index] + gaps[index];
    }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) return null;
    return {
      data: new Uint8Array(await blob.arrayBuffer()),
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
    };
  } catch {
    return null;
  }
}

/** logo 放置：优先合成为单图（跨 Excel/WPS 稳定），失败再回落三图锚定。 */
async function brandImagePlacement(logos: LogoBytes[]): Promise<XlsxImage[]> {
  const strip = await composeLogoStrip(logos);
  if (!strip) return placeBrandLogos(logos);
  const rowHeightEmu = 44 * EMU_PER_PT;
  const heightEmu = Math.round(BRAND_LOGOS[0].heightCm * EMU_PER_CM);
  const widthEmu = Math.round(heightEmu * (strip.pixelWidth / strip.pixelHeight));
  return [{
    data: strip.data,
    pixelWidth: strip.pixelWidth,
    pixelHeight: strip.pixelHeight,
    col: 0,
    row: 0,
    offsetXEmu: 0,
    offsetYEmu: Math.max(0, Math.round((rowHeightEmu - heightEmu) / 2)),
    widthEmu,
    heightEmu,
    name: "brand-strip.png",
  }];
}

/** xlsx 二进制（供 Blob 下载）；品牌图加载失败时保留文字品牌抬头。 */
export async function quoteWorkbookToArrayBuffer(wb: XlsxSheetSpec): Promise<ArrayBuffer> {
  const logos = await loadBrandLogos();
  if (logos && logos.length) {
    const first = wb.rows[0]?.cells[0];
    if (first) first.v = null;
    wb.images = await brandImagePlacement(logos);
  }
  const bytes = serializeXlsx(wb);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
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
  const lineCountValue = breakdown.lines.length;
  const escape = (value: string) => escapeHtml(value);
  const titleLines = Array.from(quote.title).reduce<string[]>((lines, char, index) => { const n = Math.floor(index / 20); lines[n] = (lines[n] ?? "") + char; return lines; }, []);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1697" viewBox="0 0 1200 1697">
  <rect width="1200" height="1697" fill="#ffffff"/>
  <rect x="0" y="0" width="1200" height="16" fill="#d00018"/>
  <rect x="96" y="180" width="72" height="6" fill="#d00018"/>
  <text x="96" y="150" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="#71717a" letter-spacing="8">报价单 · QUOTATION</text>
  <text x="96" y="270" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="44" font-weight="600" fill="#18181b">${titleLines.slice(0, 3).map((line, index) => `<tspan x="96" dy="${index === 0 ? 0 : 54}">${escape(line)}</tspan>`).join("")}</text>
  <text x="96" y="410" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="30" fill="#52525b">致 ${escape(quote.customerName)}</text>
  <line x1="96" y1="480" x2="1104" y2="480" stroke="#e4e4e7" stroke-width="2"/>
  <text x="96" y="540" font-family="PingFang SC, Microsoft YaHei, monospace" font-size="22" fill="#71717a">编号 ${escape(quote.quoteNo)} · ${escape(docDate(quote.createdAt))} · ${lineCountValue} 个明细项</text>
  <text x="96" y="760" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" fill="#71717a" letter-spacing="4">价税合计 / TOTAL</text>
  <text x="96" y="860" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="96" font-weight="600" fill="#a30c1c">${escape(formatMoney(totals.totalCents))}</text>
  <text x="96" y="920" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" fill="#3f3f46">人民币大写：${formatCentsInChinese(totals.totalCents)}</text>
  <line x1="96" y1="1000" x2="1104" y2="1000" stroke="#e4e4e7" stroke-width="2"/>
  <text x="96" y="1580" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="#a1a1aa">${escape(companyFullName)}</text>
  <rect x="0" y="1681" width="1200" height="16" fill="#d00018"/>
</svg>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}¥${(Math.abs(cents) / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
