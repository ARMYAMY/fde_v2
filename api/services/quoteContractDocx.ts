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
};

function paragraph(content: string, options: ParagraphOptions = {}): string {
  const props: string[] = [];
  if (options.keepNext) props.push("<w:keepNext/>");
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
};

function cellXml(cell: Cell): string {
  const shading = cell.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${cell.shade}"/>` : "";
  const vertical = "<w:vAlign w:val=\"center\"/>";
  const paragraphXml = paragraph(run(cell.content, { bold: cell.bold, size: cell.size }), {
    align: cell.align ?? "left",
    after: 0,
    line: 240,
  });
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${cell.width}" w:type="dxa"/>${shading}${vertical}` +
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

export function buildContractDocx(doc: QuoteContractDocument): Buffer {
  const body: string[] = [];

  body.push(
    paragraph(run("技术开发与服务合同（初稿）", { bold: true, size: 40, color: "18181B", spacing: 20 }), { align: "center", after: 60 }),
    paragraph(run("TECHNICAL DEVELOPMENT & SERVICE CONTRACT (DRAFT)", { size: 16, color: "71717A", spacing: 30 }), { align: "center", after: 80 }),
    paragraph(
      run(`合同编号 ${doc.contractNo}\u3000·\u3000依据报价 ${doc.quoteNo} v${doc.revisionNo}\u3000·\u3000${doc.issuedOn}`, { size: 17, color: "52525B" }),
      { align: "center", after: 240 },
    ),
  );

  body.push(sectionHeader("甲乙双方信息", "一"));
  body.push(
    tableXml(
      keyValueRows([
        ["甲方（客户）", doc.customer.name],
        ["甲方联系人", [doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"],
        ["乙方（服务提供方）", doc.vendor.name],
        ["乙方联系方式", [doc.vendor.contactPhone, doc.vendor.contactEmail].filter(Boolean).join(" · ") || "以签署页授权代表为准"],
        ["项目名称", doc.title],
        ["报价依据", `${doc.quoteNo}（版本 v${doc.revisionNo}）`],
        ["合同编号", doc.contractNo],
        ["我方负责人", doc.ownerName],
      ]),
      { borders: true },
    ),
  );

  body.push(sectionHeader("项目背景", "二"));
  body.push(...clauseParagraphs(doc.content.background));

  body.push(sectionHeader("服务 / 货物范围（按报价明细展开）", "三"));
  const colWidths = [600, CONTENT_WIDTH - 600 - 1700 - 1500, 1700, 1500];
  const itemRows: Cell[][] = [
    [
      { content: "序号", width: colWidths[0], shade: "F4F4F5", bold: true, size: 17, align: "center" },
      { content: "交付内容", width: colWidths[1], shade: "F4F4F5", bold: true, size: 17, align: "left" },
      { content: "数量 / 工作量", width: colWidths[2], shade: "F4F4F5", bold: true, size: 17, align: "left" },
      { content: "金额", width: colWidths[3], shade: "F4F4F5", bold: true, size: 17, align: "right" },
    ],
  ];
  doc.lines.forEach((line, index) => {
    itemRows.push([
      { content: String(index + 1), width: colWidths[0], size: 18, align: "center" },
      { content: line.label, width: colWidths[1], size: 18 },
      { content: line.workload, width: colWidths[2], size: 18 },
      { content: line.amountText, width: colWidths[3], size: 18, align: "right" },
    ]);
  });
  body.push(tableXml(itemRows, { headerRows: 1 }));

  body.push(sectionHeader("交付物清单与交付验收方式", "四"));
  body.push(...clauseParagraphs(doc.content.template.deliveryAcceptance));
  body.push(
    paragraph(run(`交付范围口径：${doc.deliveryText}；报价类型口径：${doc.modeLabel}。`, { size: 19 }), { before: 20, after: 80, line: 300, align: "both" }),
  );

  body.push(sectionHeader("合同价款", "五"));
  body.push(
    tableXml(
      keyValueRows([
        ["计价口径", doc.priceModeLabel],
        ["未税小计", doc.amounts.subtotalText],
        ["折扣", doc.amounts.discountText],
        ["增值税", doc.amounts.taxText],
        ["价税合计", doc.amounts.totalText],
        ["价税合计（大写）", doc.amounts.totalChinese || "-"],
        ["报价有效期", doc.validUntil ?? "以报价单约定为准"],
      ]),
      { borders: true },
    ),
  );
  body.push(
    paragraph(
      run("说明：上表金额以报价系统对应版本计算，合同本身不改变任何金额；本合同为初稿，最终以双方签署文本为准。", { size: 16, color: "71717A" }),
      { before: 60, after: 160 },
    ),
  );

  body.push(sectionHeader("付款方式与节点", "六"));
  body.push(...clauseParagraphs(doc.content.template.paymentTerms));

  body.push(sectionHeader("知识产权", "七"));
  body.push(...clauseParagraphs(doc.content.template.intellectualProperty));

  body.push(sectionHeader("保密条款", "八"));
  body.push(...clauseParagraphs(doc.content.template.confidentiality));

  body.push(sectionHeader("质保与售后", "九"));
  body.push(...clauseParagraphs(doc.content.template.warranty));

  body.push(sectionHeader("违约责任", "十"));
  body.push(...clauseParagraphs(doc.content.template.liability));

  body.push(sectionHeader("争议解决", "十一"));
  body.push(...clauseParagraphs(doc.content.template.disputeResolution));

  body.push(sectionHeader("签署页", "十二"));
  const signWidth = Math.floor(CONTENT_WIDTH / 2);
  body.push(
    tableXml(
      [
        [
          { content: "甲方（盖章）", width: signWidth, shade: "FAFAFA", bold: true, size: 19, align: "center" },
          { content: "乙方（盖章）", width: CONTENT_WIDTH - signWidth, shade: "FAFAFA", bold: true, size: 19, align: "center" },
        ],
        [
          { content: `单位名称：${doc.customer.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, width: signWidth, size: 18 },
          { content: `单位名称：${doc.vendor.name}\n\n授权代表（签字）：\n\n日期：      年    月    日`, width: CONTENT_WIDTH - signWidth, size: 18 },
        ],
      ],
      { headerRows: 1 },
    ),
  );

  body.push(
    paragraph(
      run(
        `本合同初稿由报价系统依据报价单 ${doc.quoteNo}（版本 v${doc.revisionNo}）生成，合同编号 ${doc.contractNo}，当前状态：${doc.statusLabel}。`,
        { size: 16, color: "71717A" },
      ),
      { before: 260 },
    ),
  );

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
    `<dc:title>${escapeXml(`技术开发与服务合同（初稿） ${doc.contractNo}`)}</dc:title>` +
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
