/**
 * 《技术开发与服务合同（初稿）》Word (.docx) 生成器。
 *
 * 与确认单 Docx 同一路线：纯手写 OOXML（不引入 docx 依赖）、A4 版面、
 * 宋体/等线中文回退、跨页重复表头、页脚页码（PAGE / NUMPAGES 域）。
 * 内容只取合同的对客字段。
 */
import type { QuoteContractDocument } from "@contracts/quoteContract";
import { createZip, type ZipEntryInput } from "../lib/minizip";

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A4（twips）：210mm × 297mm，左右 2cm，上下 2cm。 */
const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
const MARGIN = 1134;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type RunOptions = {
  bold?: boolean;
  size?: number; // half-points
  color?: string;
  spacing?: number; // character spacing in twips
};

function run(text: string, options: RunOptions = {}): string {
  const props: string[] = [];
  if (options.bold) props.push("<w:b/>");
  if (options.color) props.push(`<w:color w:val="${options.color}"/>`);
  if (options.size) props.push(`<w:sz w:val="${options.size}"/><w:szCs w:val="${options.size}"/>`);
  if (options.spacing) props.push(`<w:spacing w:val="${options.spacing}"/>`);
  const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  const pieces = text.split("\n");
  const body = pieces
    .map((piece, index) => `${index > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${escapeXml(piece)}</w:t>`)
    .join("");
  return `<w:r>${rPr}${body}</w:r>`;
}

type ParagraphOptions = {
  align?: "left" | "center" | "right" | "both";
  before?: number;
  after?: number;
  line?: number; // twips
  keepNext?: boolean;
  indent?: number;
  /** 附件页另起一页。 */
  pageBreakBefore?: boolean;
};

function paragraph(content: string, options: ParagraphOptions = {}): string {
  const props: string[] = [];
  if (options.keepNext) props.push("<w:keepNext/>");
  if (options.pageBreakBefore) props.push("<w:pageBreakBefore/>");
  const spacing = [options.before ? `w:before="${options.before}"` : "", options.after ? `w:after="${options.after}"` : "", options.line ? `w:line="${options.line}" w:lineRule="auto"` : ""]
    .filter(Boolean)
    .join(" ");
  if (spacing) props.push(`<w:spacing ${spacing}/>`);
  if (options.indent) props.push(`<w:ind w:left="${options.indent}"/>`);
  if (options.align) props.push(`<w:jc w:val="${options.align}"/>`);
  const pPr = props.length ? `<w:pPr>${props.join("")}</w:pPr>` : "";
  return `<w:p>${pPr}${content}</w:p>`;
}

type Cell = {
  content: string;
  width: number;
  shade?: string;
  bold?: boolean;
  size?: number;
  align?: "left" | "center" | "right";
  /** 横向合并的列数（默认 1）。 */
  span?: number;
};

function cellXml(cell: Cell): string {
  const shading = cell.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${cell.shade}"/>` : "";
  const span = cell.span && cell.span > 1 ? `<w:gridSpan w:val="${cell.span}"/>` : "";
  const vertical = "<w:vAlign w:val=\"center\"/>";
  const paragraphXml = paragraph(run(cell.content, { bold: cell.bold, size: cell.size }), {
    align: cell.align ?? "left",
    after: 0,
    line: 240,
  });
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${cell.width}" w:type="dxa"/>${span}${shading}${vertical}` +
    `<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>` +
    `<w:bottom w:w="60" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar>` +
    `</w:tcPr>${paragraphXml}</w:tc>`
  );
}

type TableOptions = { headerRows?: number; borders?: boolean };

const BORDER =
  "<w:tblBorders>" +
  ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="D4D4D8"/>`)
    .join("") +
  "</w:tblBorders>";

function tableXml(rows: Cell[][], options: TableOptions = {}): string {
  const headerRows = options.headerRows ?? 0;
  const borderXml = options.borders === false ? "<w:tblBorders>" + ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="nil"/>`).join("") + "</w:tblBorders>" : BORDER;
  const headerRowXml = (row: Cell[]) =>
    `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${row.map(cellXml).join("")}</w:tr>`;
  const bodyRowXml = (row: Cell[]) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${row.map(cellXml).join("")}</w:tr>`;
  const head = rows.slice(0, headerRows).map(headerRowXml).join("");
  const body = rows.slice(headerRows).map(bodyRowXml).join("");
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${CONTENT_WIDTH}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
    `${borderXml}<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${rows[0].map(cell => `<w:gridCol w:w="${cell.width}"/>`).join("")}</w:tblGrid>` +
    `${head}${body}</w:tbl>`
  );
}

function sectionHeader(title: string, index: string): string {
  return paragraph(
    run(index, { bold: true, size: 22, color: "B91C1C" }) + run(" ", { size: 22 }) + run(title, { bold: true, size: 22, color: "18181B" }),
    { before: 240, after: 120, keepNext: true },
  );
}

function clauseParagraphs(value: string): string[] {
  return String(value ?? "")
    .split("\n")
    .filter(Boolean)
    .map(piece =>
      paragraph(run(piece, { size: 19 }), { before: 20, after: 20, line: 300, align: "both" }),
    );
}

function keyValueRows(rows: Array<[string, string]>): Cell[][] {
  const labelWidth = 1700;
  const valueWidth = CONTENT_WIDTH - labelWidth;
  return rows.map(([label, value]) => [
    { content: label, width: labelWidth, shade: "FAFAFA", bold: true, size: 18, align: "left" },
    { content: value, width: valueWidth, size: 19, align: "left" },
  ]);
}

function cell(content: string, width: number, options: Omit<Cell, "content" | "width"> = {}): Cell {
  return { content, width, ...options };
}

const PO_ANNUAL_WIDTHS = [500, 1000, 3200, 620, 1100, 620, 1150, CONTENT_WIDTH - 8190];
const PO_CUSTOM_WIDTHS = [500, 3400, 900, 1200, 1600, CONTENT_WIDTH - 7600];

/** 附件一 ①：年度订阅/运维/增值两段表（表头 + 明细 + 税率/每年总价/年合计）。 */
function purchaseOrderAnnualTable(doc: QuoteContractDocument): string {
  const lines = doc.purchaseOrder.annualLines;
  const head = ["序号", "产品类型", "服务的名称和描述", "数量", "单价（未税）", "单位", "总价（未税）", "备注"].map((label, index) =>
    cell(label, PO_ANNUAL_WIDTHS[index], {
      shade: "F4F4F5", bold: true, size: 16,
      align: index === 0 || index === 3 || index === 5 ? "center" : index >= 6 ? "right" : "left",
    }));
  const rows: Cell[][] = [head];
  if (lines.length === 0) {
    rows.push([cell("（本采购订单不包含年度订阅类产品）", CONTENT_WIDTH, { span: 8, size: 17, align: "center" })]);
  } else {
    lines.forEach((line, index) => {
      rows.push([
        cell(String(index + 1), PO_ANNUAL_WIDTHS[0], { size: 17, align: "center" }),
        cell(line.productType, PO_ANNUAL_WIDTHS[1], { size: 17 }),
        cell(line.label, PO_ANNUAL_WIDTHS[2], { size: 17 }),
        cell(line.quantityText, PO_ANNUAL_WIDTHS[3], { size: 17, align: "center" }),
        cell(line.unitPriceText, PO_ANNUAL_WIDTHS[4], { size: 17, align: "right" }),
        cell(line.unitText, PO_ANNUAL_WIDTHS[5], { size: 17, align: "center" }),
        cell(line.totalText, PO_ANNUAL_WIDTHS[6], { size: 17, align: "right" }),
        cell(line.remark, PO_ANNUAL_WIDTHS[7], { size: 16 }),
      ]);
    });
  }
  const totals = doc.purchaseOrder.annualTotals;
  const totalRows: Array<[string, string]> = [
    ["税率", totals.taxRateText],
    ["每年总价（未税）", totals.excludingTaxText],
    ["每年总价（含税）", totals.includingTaxText],
    ["年合计（未税）", totals.excludingTaxText],
    ["年合计（含税）", totals.includingTaxText],
  ];
  for (const [label, value] of totalRows) {
    rows.push([
      cell(label, CONTENT_WIDTH - PO_ANNUAL_WIDTHS[7], { span: 7, shade: "FAFAFA", bold: true, size: 17 }),
      cell(value, PO_ANNUAL_WIDTHS[7], { size: 17, align: "right" }),
    ]);
  }
  return tableXml(rows, { headerRows: 1 });
}

/** 附件一 ②：定制化服务按人天计价表（含总价未税/税率/总价含税）。 */
function purchaseOrderCustomTable(doc: QuoteContractDocument): string {
  const lines = doc.purchaseOrder.customLines;
  const head = ["序号", "服务的名称和描述", "数量（人天）", "单价（未税）", "总价（未税）", "税率"].map((label, index) =>
    cell(label, PO_CUSTOM_WIDTHS[index], {
      shade: "F4F4F5", bold: true, size: 16,
      align: index === 0 || index === 2 ? "center" : index >= 3 ? "right" : "left",
    }));
  const rows: Cell[][] = [head];
  if (lines.length === 0) {
    rows.push([cell("（本采购订单不包含定制化服务）", CONTENT_WIDTH, { span: 6, size: 17, align: "center" })]);
  } else {
    lines.forEach((line, index) => {
      rows.push([
        cell(String(index + 1), PO_CUSTOM_WIDTHS[0], { size: 17, align: "center" }),
        cell(line.label, PO_CUSTOM_WIDTHS[1], { size: 17 }),
        cell(line.quantityText, PO_CUSTOM_WIDTHS[2], { size: 17, align: "center" }),
        cell(line.unitPriceText, PO_CUSTOM_WIDTHS[3], { size: 17, align: "right" }),
        cell(line.totalText, PO_CUSTOM_WIDTHS[4], { size: 17, align: "right" }),
        cell(line.taxRateText, PO_CUSTOM_WIDTHS[5], { size: 17, align: "center" }),
      ]);
    });
  }
  const totals = doc.purchaseOrder.customTotals;
  for (const [label, value] of [["总价（未税）", totals.excludingTaxText], ["税率", totals.taxRateText], ["总价（含税）", totals.includingTaxText]] as Array<[string, string]>) {
    rows.push([
      cell(label, CONTENT_WIDTH - PO_CUSTOM_WIDTHS[5], { span: 5, shade: "FAFAFA", bold: true, size: 17 }),
      cell(value, PO_CUSTOM_WIDTHS[5], { size: 17, align: "right" }),
    ]);
  }
  return tableXml(rows, { headerRows: 1 });
}

/** 附件二：验收报告表单（合同名称/编号、服务产品、服务内容、验收结果、双方盖章）。 */
function acceptanceTable(doc: QuoteContractDocument): string {
  const labelWidth = 1600;
  const valueWidth = Math.floor((CONTENT_WIDTH - labelWidth * 2) / 2);
  const wide = CONTENT_WIDTH - labelWidth;
  const report = doc.acceptance;
  const rows: Cell[][] = [
    [
      cell("合同名称", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }),
      cell(report.contractName, valueWidth, { size: 17 }),
      cell("合同编号", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }),
      cell(report.contractNo, CONTENT_WIDTH - labelWidth * 2 - valueWidth, { size: 17 }),
    ],
    [cell("服务产品", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }), cell(report.serviceProduct, wide, { span: 3, size: 17 })],
    [cell("服务内容", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }), cell(report.serviceContent, wide, { span: 3, size: 16 })],
    [
      cell("验收结果", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }),
      cell([report.resultText, report.remark].filter(Boolean).join("\n"), wide, { span: 3, size: 16 }),
    ],
    [
      cell("服务提供方（盖章）", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }),
      cell("签约代表：\n\n年    月    日", valueWidth, { size: 17 }),
      cell("服务接受方（盖章）", labelWidth, { shade: "FAFAFA", bold: true, size: 17 }),
      cell("签约代表：\n\n年    月    日", CONTENT_WIDTH - labelWidth * 2 - valueWidth, { size: 17 }),
    ],
  ];
  return tableXml(rows, { headerRows: 1 });
}

/** 附件签署栏：甲乙双方盖章/授权代表/日期。 */
function attachmentSignatureTable(doc: QuoteContractDocument): string {
  const half = Math.floor(CONTENT_WIDTH / 2);
  return tableXml(
    [
      [
        cell("甲方（盖章）", half, { shade: "FAFAFA", bold: true, size: 19, align: "center" }),
        cell("乙方（盖章）", CONTENT_WIDTH - half, { shade: "FAFAFA", bold: true, size: 19, align: "center" }),
      ],
      [
        cell(`单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, half, { size: 18 }),
        cell(`单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, CONTENT_WIDTH - half, { size: 18 }),
      ],
    ],
    { headerRows: 1 },
  );
}

export function buildContractDocx(doc: QuoteContractDocument): Buffer {
  const body: string[] = [];

  body.push(
    paragraph(run("服务销售合同", { bold: true, size: 40, color: "18181B", spacing: 20 }), { align: "center", after: 60 }),
    paragraph(run("SERVICE SALES CONTRACT", { size: 16, color: "71717A", spacing: 30 }), { align: "center", after: 80 }),
    paragraph(
      run(`合同编号 ${doc.contractNo}\u3000·\u3000依据报价 ${doc.quoteNo} v${doc.revisionNo}\u3000·\u3000${doc.issuedOn}`, { size: 17, color: "52525B" }),
      { align: "center", after: 240 },
    ),
  );

  const meta = doc.content.meta;
  const clauses = doc.content.clauses;
  const partyContact = (party: QuoteContractDocument["customer"]) =>
    `${party.contactName || "以签署页授权代表为准"}${party.contactPhone ? `，联系电话：${party.contactPhone}` : ""}${party.contactEmail ? `，邮箱：${party.contactEmail}` : ""}`;
  const buyerContact = meta.customerContactText || partyContact(doc.customer);
  const buyerAddress = meta.customerAddress || doc.customer.address || "以双方书面确认的地址为准";

  body.push(
    tableXml(
      keyValueRows([
        ["甲方", doc.customer.name],
        ["甲方联系人", buyerContact],
        ["甲方联系地址", buyerAddress],
        ["乙方", doc.vendor.name],
        ["乙方联系人", partyContact(doc.vendor)],
        ["乙方联系地址", doc.vendor.address || "以双方书面确认的地址为准"],
        ["项目名称", doc.title],
        ["报价依据", `${doc.quoteNo}（版本 v${doc.revisionNo}）`],
      ]),
      { borders: true },
    ),
  );
  body.push(...clauseParagraphs(doc.content.background));

  body.push(sectionHeader("采购及服务内容", "一"));
  body.push(...clauseParagraphs(clauses.purchaseService));

  body.push(sectionHeader("服务期限及相关信息", "二"));
  body.push(
    ...clauseParagraphs(clauses.serviceTerm),
    paragraph(run("2. 服务联系人：双方确定，在本合同有效期内，甲乙双方共同指定下授权人为本服务联系人：", { size: 19 }), { before: 20, after: 20, line: 300, align: "both" }),
    paragraph(run(`甲方指定：${buyerContact}。`, { size: 19 }), { before: 20, after: 20, line: 300, align: "both" }),
    paragraph(run(`乙方指定：${partyContact(doc.vendor)}。`, { size: 19 }), { before: 20, after: 20, line: 300, align: "both" }),
    paragraph(
      run("任何一方变更上述服务联系人的，应当于变更前 5 日以书面形式通知另一方；未及时通知并影响本合同履行或造成损失的，应当承担相应责任。", { size: 19 }),
      { before: 20, after: 60, line: 300, align: "both" },
    ),
  );

  body.push(sectionHeader("价款及支付", "三"));
  body.push(...clauseParagraphs(clauses.payment));
  body.push(
    tableXml(
      keyValueRows([
        ["公司名称", doc.vendor.name],
        ["公司地址", doc.vendor.address || "—"],
        ["公司税号", doc.vendor.taxNo || "—"],
        ["开户行", doc.vendor.bankName || "—"],
        ["开户行账号", doc.vendor.bankAccount || "—"],
        ["行号", doc.vendor.bankCode || "—"],
        ["发票税率", meta.invoiceTaxRate || "以采购订单约定为准"],
      ]),
      { borders: true },
    ),
  );

  body.push(sectionHeader("服务验收与异议", "四"));
  body.push(...clauseParagraphs(clauses.acceptance));

  body.push(sectionHeader("所有权和知识产权", "五"));
  body.push(...clauseParagraphs(clauses.intellectualProperty));

  body.push(sectionHeader("保密及合规要求", "六"));
  body.push(...clauseParagraphs(clauses.confidentialityCompliance));

  body.push(sectionHeader("违约责任", "七"));
  body.push(...clauseParagraphs(clauses.liability));

  body.push(sectionHeader("免责条款", "八"));
  body.push(...clauseParagraphs(clauses.forceMajeure));

  body.push(sectionHeader("争议解决方式", "九"));
  body.push(...clauseParagraphs(clauses.disputeResolution));

  body.push(sectionHeader("合同的生效和变更", "十"));
  body.push(...clauseParagraphs(clauses.effectiveness));

  body.push(sectionHeader("其他约定", "十一"));
  body.push(...clauseParagraphs(clauses.otherTerms));
  body.push(
    paragraph(run(`合同签订地：${meta.signingPlace || "以双方签署为准"}。`, { size: 19 }), { before: 40, after: 10, line: 300 }),
    paragraph(run(`本合同一式${meta.copies || "肆"}份，双方各持贰份，具有同等效力；合同附件经双方确认后作为本合同不可分割的组成部分，与本合同具有同等法律效力。`, { size: 19 }), { before: 10, after: 60, line: 300, align: "both" }),
  );

  body.push(sectionHeader("签署栏", ""));
  body.push(
    tableXml(
      [
        [
          { content: "甲方（盖章）", width: Math.floor(CONTENT_WIDTH / 2), shade: "FAFAFA", bold: true, size: 19, align: "center" },
          { content: "乙方（盖章）", width: CONTENT_WIDTH - Math.floor(CONTENT_WIDTH / 2), shade: "FAFAFA", bold: true, size: 19, align: "center" },
        ],
        [
          { content: `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, width: Math.floor(CONTENT_WIDTH / 2), size: 18 },
          { content: `单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, width: CONTENT_WIDTH - Math.floor(CONTENT_WIDTH / 2), size: 18 },
        ],
      ],
      { headerRows: 1 },
    ),
  );
  body.push(
    paragraph(
      run(
        `本合同依据报价单 ${doc.quoteNo}（版本 v${doc.revisionNo}）生成，合同编号 ${doc.contractNo}，当前状态：${doc.statusLabel}。`,
        { size: 16, color: "71717A" },
      ),
      { before: 260 },
    ),
  );

  // 附件一：采购订单
  body.push(
    paragraph(run("附件一 · 采购订单", { bold: true, size: 26, color: "18181B" }), { pageBreakBefore: true, align: "center", after: 60 }),
    paragraph(run("本采购订单作为主协议附件，是主协议不可分割的一部分，采购订单经双方盖章后生效", { size: 15, color: "71717A" }), { align: "center", after: 120 }),
    paragraph(run("一、产品明细", { bold: true, size: 20, color: "18181B" }), { after: 60, keepNext: true }),
  );
  body.push(purchaseOrderAnnualTable(doc));
  body.push(paragraph(run("二、定制化服务", { bold: true, size: 20, color: "18181B" }), { before: 160, after: 60, keepNext: true }));
  body.push(purchaseOrderCustomTable(doc));
  body.push(paragraph(run("三、交付地点及信息", { bold: true, size: 20, color: "18181B" }), { before: 160, after: 60, keepNext: true }));
  body.push(...clauseParagraphs(doc.purchaseOrder.deliveryText));
  body.push(paragraph(run("四、其他", { bold: true, size: 20, color: "18181B" }), { before: 160, after: 60, keepNext: true }));
  body.push(
    ...clauseParagraphs([
      "1. 本采购订单一式二份，双方各执一份，具有同等法律效力。",
      "2. 本订单与主协议约定不一致的，以本订单约定为准。",
    ].join("\n")),
  );
  body.push(attachmentSignatureTable(doc));

  // 附件二：验收报告
  body.push(
    paragraph(run("附件二 · 验收报告", { bold: true, size: 26, color: "18181B" }), { pageBreakBefore: true, align: "center", after: 60 }),
    paragraph(run("服务提供方与服务接受方依据本报告确认服务内容与验收结果", { size: 15, color: "71717A" }), { align: "center", after: 120 }),
  );
  body.push(acceptanceTable(doc));

  const sectPr =
    `<w:sectPr><w:footerReference w:type="default" r:id="rId2"/>` +
    `<w:pgSz w:w="${PAGE_WIDTH}" w:h="${PAGE_HEIGHT}"/>` +
    `<w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="851" w:footer="708" w:gutter="0"/>` +
    `<w:cols w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr>`;

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}"><w:body>${body.join("")}${sectPr}</w:body></w:document>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体" w:cs="Calibri"/>` +
    `<w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="280" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `</w:styles>`;

  const field = (instr: string) =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>` +
    `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

  const footerXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:ftr xmlns:w="${NS_W}" xmlns:r="${NS_R}">` +
    paragraph(
      run(`${doc.vendor.name}\u3000·\u3000${doc.contractNo}`, { size: 15, color: "A1A1AA" }) +
        run("\u3000·\u3000第 ", { size: 15, color: "A1A1AA" }) +
        field("PAGE") +
        run(" 页 / 共 ", { size: 15, color: "A1A1AA" }) +
        field("NUMPAGES") +
        run(" 页", { size: 15, color: "A1A1AA" }),
      { align: "center", after: 0 },
    ) +
    `</w:ftr>`;

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `</Types>`;

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `</Relationships>`;

  const documentRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` +
    `</Relationships>`;

  const coreXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(`服务销售合同 ${doc.contractNo}`)}</dc:title>` +
    `<dc:subject>${escapeXml(doc.title)}</dc:subject>` +
    `<dc:creator>${escapeXml(doc.vendor.name)}</dc:creator>` +
    `<cp:revision>1</cp:revision>` +
    `</cp:coreProperties>`;

  const entries: ZipEntryInput[] = [
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/footer1.xml", data: footerXml },
    { name: "word/_rels/document.xml.rels", data: documentRels },
    { name: "docProps/core.xml", data: coreXml },
  ];
  return createZip(entries);
}
