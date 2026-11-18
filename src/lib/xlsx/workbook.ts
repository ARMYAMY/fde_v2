/**
 * 最小 OOXML 工作簿写入器（按需生成，供报价单 Excel 使用）。
 *
 * 为什么不用 SheetJS 写入：社区版写入时会丢弃单元格样式（颜色/字体/边框），
 * 导出物只能是一张"裸数据表"。这里手写 styles.xml / drawing.xml / 打印设置，
 * 才能做到品牌抬头、斑马纹、红色合计区与 A4 打印版式。
 *
 * 只实现报价单用得到的子集：内联字符串、数值、公式、合并、列宽/行高、
 * 单元格样式、PNG 图片锚定、打印标题/页脚、冻结窗格。
 */
import { createStoredZip, type ZipEntry } from "./zipStore";

export type XlsxFont = {
  name?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
};

export type XlsxBorder = {
  style?: "thin" | "medium" | "thick" | "dashed";
  color?: string;
  top?: boolean;
  bottom?: boolean;
  left?: boolean;
  right?: boolean;
};

export type XlsxCellStyle = {
  font?: XlsxFont;
  /** 纯色填充，ARGB（如 FFFDF0F2） */
  fill?: string;
  border?: XlsxBorder;
  align?: "left" | "center" | "right";
  vAlign?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** 自定义数字格式代码，如 #,##0.00 */
  numFmt?: string;
  indent?: number;
};

export type XlsxCell = {
  /** 字符串或数值；null 表示空单元格（仍可带样式，用于合并区填充） */
  v: string | number | null;
  s?: XlsxCellStyle;
  /** 公式（不带等号），需同时提供缓存值 v */
  f?: string;
};

export type XlsxRow = { height?: number; cells: XlsxCell[] };

export type XlsxImage = {
  data: Uint8Array;
  /** 像素宽高（仅元数据，放置尺寸以 widthEmu/heightEmu 为准） */
  pixelWidth: number;
  pixelHeight: number;
  /** 左上角锚点：0 基列/行 */
  col: number;
  row: number;
  offsetXEmu?: number;
  offsetYEmu?: number;
  widthEmu: number;
  heightEmu: number;
  name?: string;
};

export type XlsxSheetSpec = {
  sheetName: string;
  columns: number[];
  rows: XlsxRow[];
  merges?: string[];
  images?: XlsxImage[];
  /** 打印时每页重复的行，如 "$1:$12" */
  printTitleRows?: string;
  footer?: { left?: string; center?: string; right?: string };
  /** 冻结前 N 行 */
  freezeRows?: number;
  tabColor?: string;
  /** 文档属性 */
  title?: string;
  subject?: string;
  creator?: string;
  createdAt?: string;
};

const DEFAULT_FONT_NAME = "微软雅黑";
const DEFAULT_FONT_SIZE = 10;
const DEFAULT_FONT_COLOR = "FF18181B";
const DEFAULT_BORDER_COLOR = "FFE4E4E7";

type FontRecord = Required<XlsxFont>;
type XfRecord = { fontId: number; fillId: number; borderId: number; numFmtId: number; style: XlsxCellStyle };

type StyleRegistry = {
  fonts: FontRecord[];
  fontKeys: Map<string, number>;
  fills: string[];
  fillKeys: Map<string, number>;
  borders: XlsxBorder[];
  borderKeys: Map<string, number>;
  numFmts: { id: number; code: string }[];
  numFmtKeys: Map<string, number>;
  xfs: XfRecord[];
  xfKeys: Map<string, number>;
};

function escapeXml(value: string): string {
  // XML 1.0 只允许 TAB/LF/CR 三种控制字符；其余控制字符会让 Excel 报“文件损坏”。
  const withoutControls = Array.from(value)
    .filter(char => {
      const code = char.codePointAt(0) ?? 0;
      if (code === 0x09 || code === 0x0a || code === 0x0d) return true;
      return !(code < 0x20 || (code >= 0x7f && code <= 0x9f));
    })
    .join("");
  return withoutControls
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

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

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function createRegistry(): StyleRegistry {
  const registry: StyleRegistry = {
    fonts: [],
    fontKeys: new Map(),
    fills: ["", ""], // 0/1 号填充被 OOXML 约定占用
    fillKeys: new Map(),
    borders: [],
    borderKeys: new Map(),
    numFmts: [],
    numFmtKeys: new Map(),
    xfs: [],
    xfKeys: new Map(),
  };
  registerFont(registry, {});
  registerBorder(registry, {});
  registerStyle(registry, undefined);
  return registry;
}

function registerFont(registry: StyleRegistry, spec: XlsxFont): number {
  const record: FontRecord = {
    name: spec.name ?? DEFAULT_FONT_NAME,
    size: spec.size ?? DEFAULT_FONT_SIZE,
    bold: spec.bold ?? false,
    italic: spec.italic ?? false,
    underline: spec.underline ?? false,
    color: spec.color ?? DEFAULT_FONT_COLOR,
  };
  const key = JSON.stringify(record);
  const existing = registry.fontKeys.get(key);
  if (existing !== undefined) return existing;
  registry.fonts.push(record);
  registry.fontKeys.set(key, registry.fonts.length - 1);
  return registry.fonts.length - 1;
}

function registerFill(registry: StyleRegistry, color: string): number {
  const existing = registry.fillKeys.get(color);
  if (existing !== undefined) return existing;
  registry.fills.push(color);
  registry.fillKeys.set(color, registry.fills.length - 1);
  return registry.fills.length - 1;
}

function registerBorder(registry: StyleRegistry, spec: XlsxBorder): number {
  const key = JSON.stringify(spec);
  const existing = registry.borderKeys.get(key);
  if (existing !== undefined) return existing;
  registry.borders.push(spec);
  registry.borderKeys.set(key, registry.borders.length - 1);
  return registry.borders.length - 1;
}

function registerNumFmt(registry: StyleRegistry, code: string): number {
  const existing = registry.numFmtKeys.get(code);
  if (existing !== undefined) return existing;
  const id = 164 + registry.numFmts.length;
  registry.numFmts.push({ id, code });
  registry.numFmtKeys.set(code, id);
  return id;
}

function registerStyle(registry: StyleRegistry, style: XlsxCellStyle | undefined): number {
  const key = style ? JSON.stringify(style) : "";
  const existing = registry.xfKeys.get(key);
  if (existing !== undefined) return existing;
  const fontId = style?.font ? registerFont(registry, style.font) : 0;
  const fillId = style?.fill ? registerFill(registry, style.fill) : 0;
  const borderId = style?.border ? registerBorder(registry, style.border) : 0;
  const numFmtId = style?.numFmt ? registerNumFmt(registry, style.numFmt) : 0;
  registry.xfs.push({ fontId, fillId, borderId, numFmtId, style: style ?? {} });
  registry.xfKeys.set(key, registry.xfs.length - 1);
  return registry.xfs.length - 1;
}

function fontXml(font: FontRecord): string {
  return [
    `<sz val="${font.size}"/>`,
    font.bold ? "<b/>" : "",
    font.italic ? "<i/>" : "",
    font.underline ? "<u/>" : "",
    `<color rgb="${font.color}"/>`,
    `<name val="${escapeXml(font.name)}"/>`,
    `<charset val="134"/>`,
    `<family val="2"/>`,
  ].join("");
}

function borderSideXml(tag: "left" | "right" | "top" | "bottom", border: XlsxBorder | undefined): string {
  if (!border || !border[tag]) return `<${tag}/>`;
  const style = border.style ?? "thin";
  const color = border.color ?? DEFAULT_BORDER_COLOR;
  return `<${tag} style="${style}"><color rgb="${color}"/></${tag}>`;
}

function stylesXml(registry: StyleRegistry): string {
  const fonts = registry.fonts.map(font => `<font>${fontXml(font)}</font>`).join("");
  const fills = registry.fills
    .map((color, index) => {
      if (index === 0) return '<fill><patternFill patternType="none"/></fill>';
      if (index === 1) return '<fill><patternFill patternType="gray125"/></fill>';
      return `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
    })
    .join("");
  const borders = registry.borders
    .map(border =>
      `<border>${borderSideXml("left", border)}${borderSideXml("right", border)}${borderSideXml("top", border)}${borderSideXml("bottom", border)}<diagonal/></border>`
    )
    .join("");
  const numFmts = registry.numFmts.length
    ? `<numFmts count="${registry.numFmts.length}">${registry.numFmts.map(fmt => `<numFmt numFmtId="${fmt.id}" formatCode="${escapeXml(fmt.code)}"/>`).join("")}</numFmts>`
    : "";
  const xfs = registry.xfs
    .map(xf => {
      const attrs = [
        `numFmtId="${xf.numFmtId}"`,
        `fontId="${xf.fontId}"`,
        `fillId="${xf.fillId}"`,
        `borderId="${xf.borderId}"`,
        'xfId="0"',
      ];
      if (xf.numFmtId) attrs.push('applyNumberFormat="1"');
      if (xf.fontId) attrs.push('applyFont="1"');
      if (xf.fillId) attrs.push('applyFill="1"');
      if (xf.borderId) attrs.push('applyBorder="1"');
      const style = xf.style;
      const alignment: string[] = [];
      if (style.align) alignment.push(`horizontal="${style.align}"`);
      if (style.vAlign) alignment.push(`vertical="${style.vAlign === "middle" ? "center" : style.vAlign}"`);
      if (style.wrap) alignment.push('wrapText="1"');
      if (style.indent) alignment.push(`indent="${style.indent}"`);
      if (alignment.length) attrs.push('applyAlignment="1"');
      const body = alignment.length ? `<alignment ${alignment.join(" ")}/>` : "";
      return `<xf ${attrs.join(" ")}>${body}</xf>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${numFmts}
<fonts count="${registry.fonts.length}">${fonts}</fonts>
<fills count="${registry.fills.length}">${fills}</fills>
<borders count="${registry.borders.length}">${borders}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${registry.xfs.length}">${xfs}</cellXfs>
<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>
<dxfs count="0"/>
<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>
</styleSheet>`;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Object.is(value, -0)) return "0";
  return String(value);
}

function cellXml(ref: string, cell: XlsxCell, styleId: number): string {
  const attrs = [`r="${ref}"`];
  if (styleId) attrs.push(`s="${styleId}"`);
  if (typeof cell.v === "number") {
    const formula = cell.f ? `<f>${escapeXml(cell.f)}</f>` : "";
    return `<c ${attrs.join(" ")}>${formula}<v>${formatNumber(cell.v)}</v></c>`;
  }
  if (typeof cell.v === "string" && cell.v.length > 0) {
    return `<c ${attrs.join(" ")} t="inlineStr"><is><t xml:space="preserve">${escapeXml(normalizeText(cell.v))}</t></is></c>`;
  }
  // 空单元格：只写样式（合并区底色/边框）
  return `<c ${attrs.join(" ")}/>`;
}

function sheetXml(spec: XlsxSheetSpec, styleIds: Map<XlsxCell, number>, hasDrawing: boolean): string {
  const rows = spec.rows.map((row, rowIndex) => {
    const heightAttr = row.height ? ` ht="${row.height}" customHeight="1"` : "";
    const cells = row.cells
      .map((cell, colIndex) => {
        if (!cell) return "";
        return cellXml(`${columnLetter(colIndex)}${rowIndex + 1}`, cell, styleIds.get(cell) ?? 0);
      })
      .join("");
    return `<row r="${rowIndex + 1}"${heightAttr}>${cells}</row>`;
  }).join("");

  const maxCols = Math.max(1, spec.columns.length);
  const dimension = `A1:${columnLetter(maxCols - 1)}${Math.max(1, spec.rows.length)}`;
  const cols = spec.columns
    .map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    .join("");
  const merges = spec.merges?.length
    ? `<mergeCells count="${spec.merges.length}">${spec.merges.map(ref => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`
    : "";
  const pane = spec.freezeRows && spec.freezeRows > 0
    ? `<pane ySplit="${spec.freezeRows}" topLeftCell="A${spec.freezeRows + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${spec.freezeRows + 1}" sqref="A${spec.freezeRows + 1}"/>`
    : "";
  const tabColor = spec.tabColor ? `<tabColor rgb="${spec.tabColor}"/>` : "";
  const footer = spec.footer
    ? `<headerFooter><oddFooter>&amp;L${escapeXml(spec.footer.left ?? "")}&amp;C${escapeXml(spec.footer.center ?? "")}&amp;R${escapeXml(spec.footer.right ?? "")}</oddFooter></headerFooter>`
    : "";
  const drawing = hasDrawing ? '<drawing r:id="rId1"/>' : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr>${tabColor}<pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="${dimension}"/>
<sheetViews><sheetView showGridLines="0" tabSelected="1" zoomScale="90" zoomScaleNormal="90" workbookViewId="0">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="14.5" baseColWidth="10"/>
<cols>${cols}</cols>
<sheetData>${rows}</sheetData>
${merges}
<printOptions horizontalCentered="1"/>
<pageMargins left="0.51" right="0.51" top="0.59" bottom="0.59" header="0.24" footer="0.28"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0" horizontalDpi="600" verticalDpi="600"/>
${footer}
${drawing}
</worksheet>`;
}

function drawingXml(images: XlsxImage[]): string {
  const anchors = images.map((image, index) => {
    const id = index + 1;
    return `<xdr:oneCellAnchor>
<xdr:from><xdr:col>${image.col}</xdr:col><xdr:colOff>${Math.round(image.offsetXEmu ?? 0)}</xdr:colOff><xdr:row>${image.row}</xdr:row><xdr:rowOff>${Math.round(image.offsetYEmu ?? 0)}</xdr:rowOff></xdr:from>
<xdr:ext cx="${Math.round(image.widthEmu)}" cy="${Math.round(image.heightEmu)}"/>
<xdr:pic>
<xdr:nvPicPr><xdr:cNvPr id="${id}" name="${escapeXml(image.name ?? `image${id}.png`)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
<xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(image.widthEmu)}" cy="${Math.round(image.heightEmu)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
</xdr:pic>
<xdr:clientData/>
</xdr:oneCellAnchor>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
}

function workbookXml(spec: XlsxSheetSpec): string {
  const printTitles = spec.printTitleRows
    ? `<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${escapeXml(spec.sheetName)}'!${spec.printTitleRows}</definedName></definedNames>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="23401"/>
<workbookPr defaultThemeVersion="164011"/>
<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>
<sheets><sheet name="${escapeXml(spec.sheetName)}" sheetId="1" r:id="rId1"/></sheets>
${printTitles}
<calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;
}

function contentTypesXml(hasDrawing: boolean): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${hasDrawing ? '<Default Extension="png" ContentType="image/png"/>' : ""}
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${hasDrawing ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ""}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
}

function rootRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
}

function workbookRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
}

function sheetRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`;
}

function drawingRelsXml(images: XlsxImage[]): string {
  const rels = images
    .map((_image, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${index + 1}.png"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
}

function coreXml(spec: XlsxSheetSpec): string {
  const created = spec.createdAt ?? new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${escapeXml(spec.title ?? spec.sheetName)}</dc:title>
<dc:subject>${escapeXml(spec.subject ?? "")}</dc:subject>
<dc:creator>${escapeXml(spec.creator ?? "FDE 技术交付中心")}</dc:creator>
<cp:lastModifiedBy>${escapeXml(spec.creator ?? "FDE 技术交付中心")}</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified>
</cp:coreProperties>`;
}

function appXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>Microsoft Excel</Application>
<DocSecurity>0</DocSecurity>
<ScaleCrop>false</ScaleCrop>
<LinksUpToDate>false</LinksUpToDate>
<SharedDoc>false</SharedDoc>
<HyperlinksChanged>false</HyperlinksChanged>
<AppVersion>16.0300</AppVersion>
</Properties>`;
}

/** 序列化为 xlsx 字节（STORE 压缩、UTF-8）。 */
export function serializeXlsx(spec: XlsxSheetSpec): Uint8Array {
  const registry = createRegistry();
  const styleIds = new Map<XlsxCell, number>();
  for (const row of spec.rows) {
    for (const cell of row.cells) {
      if (!cell) continue;
      styleIds.set(cell, registerStyle(registry, cell.s));
    }
  }

  const images = spec.images ?? [];
  const hasDrawing = images.length > 0;
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: text(contentTypesXml(hasDrawing)) },
    { name: "_rels/.rels", data: text(rootRelsXml()) },
    { name: "docProps/core.xml", data: text(coreXml(spec)) },
    { name: "docProps/app.xml", data: text(appXml()) },
    { name: "xl/workbook.xml", data: text(workbookXml(spec)) },
    { name: "xl/_rels/workbook.xml.rels", data: text(workbookRelsXml()) },
    { name: "xl/styles.xml", data: text(stylesXml(registry)) },
    { name: "xl/worksheets/sheet1.xml", data: text(sheetXml(spec, styleIds, hasDrawing)) },
  ];
  if (hasDrawing) {
    entries.push({ name: "xl/worksheets/_rels/sheet1.xml.rels", data: text(sheetRelsXml()) });
    entries.push({ name: "xl/drawings/drawing1.xml", data: text(drawingXml(images)) });
    entries.push({ name: "xl/drawings/_rels/drawing1.xml.rels", data: text(drawingRelsXml(images)) });
    images.forEach((image, index) => {
      entries.push({ name: `xl/media/image${index + 1}.png`, data: image.data });
    });
  }
  return createStoredZip(entries);
}
