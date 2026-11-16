/**
 * 最小 PDF 写入器：每页 = 一张 JPEG 页面图像（保证中文排版与打印观感一致）
 *               + 一条不可见文本层（Tr 3，Identity-H + ToUnicode，供搜索/复制/抽取）。
 *
 * 设计取舍：不引入第三方 PDF 库，也不依赖服务器安装 CJK TrueType 字体；
 * 中文由 @napi-rs/canvas 用系统 Noto CJK 渲染成图，PDF 文本层只负责可检索性。
 *
 * 对象编号布局（1 基，固定）：
 *   1 Catalog / 2 Pages / 3 Type0 / 4 CIDFontType2 / 5 FontDescriptor / 6 ToUnicode
 *   7+3i Page / 8+3i Contents / 9+3i Image / 末位 Info
 */
import { deflateSync } from "node:zlib";

export type PdfTextRun = {
  /** 文本内容（BMP 外字符降级为 □）。 */
  text: string;
  /** PDF 用户空间坐标（左下角原点，单位 pt）。 */
  x: number;
  y: number;
  size: number;
};

export type PdfPage = {
  jpeg: Buffer;
  imageWidth: number;
  imageHeight: number;
  /** 不可见文本层，按阅读顺序。 */
  runs: PdfTextRun[];
};

export type PdfMeta = {
  title: string;
  subject?: string;
  author?: string;
  creator?: string;
};

export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;

const TO_UNICODE_CMAP = [
  "/CIDInit /ProcSet findresource begin",
  "12 dict begin begincmap",
  "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
  "/CMapName /Adobe-Identity-UCS def",
  "/CMapType 2 def",
  "1 begincodespacerange <0000> <FFFF> endcodespacerange",
  "1 beginbfrange",
  "<0000> <FFFF> <0000>",
  "endbfrange",
  "endcmap",
  "CMapName currentdict /CMap defineresource pop",
  "end",
  "end",
].join("\n");

/** Identity-H：每字符 2 字节 CID == Unicode 码位；非 BMP 与 NUL 降级为 □（U+25A1）。 */
export function encodePdfText(text: string): string {
  let result = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0xffff || code === 0) {
      result += "25a1";
      continue;
    }
    result += code.toString(16).padStart(4, "0").toUpperCase();
  }
  return result;
}

function escapePdfString(value: string): string {
  return value.replace(/[\\()]/g, match => `\\${match}`);
}

function infoString(value: string): string {
  return `(${escapePdfString(value.replace(/[^\x20-\x7e]/g, "?"))})`;
}

function contentStream(page: PdfPage): string {
  const ops: string[] = [`q ${A4_WIDTH_PT} 0 0 ${A4_HEIGHT_PT} 0 0 cm /Im1 Do Q`, "BT 3 Tr 0.6 w"];
  for (const run of page.runs) {
    if (!run.text) continue;
    ops.push(
      `/F1 ${run.size.toFixed(2)} Tf 1 0 0 1 ${run.x.toFixed(2)} ${run.y.toFixed(2)} Tm <${encodePdfText(run.text)}> Tj`,
    );
  }
  ops.push("ET");
  return ops.join("\n");
}

type PdfObject = string | { prefix: string; body: Buffer };

export function buildPdf(pages: readonly PdfPage[], meta: PdfMeta): Buffer {
  if (!pages.length) throw new Error("PDF 至少需要一页");

  const objects: PdfObject[] = [];
  const pageNumbers = pages.map((_, index) => 7 + index * 3);
  const kids = pageNumbers.map(no => `${no} 0 R`).join(" ");

  objects.push(`<< /Type /Catalog /Pages 2 0 R >>`);
  objects.push(`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);
  objects.push(
    `<< /Type /Font /Subtype /Type0 /BaseFont /FDEConfirm /Encoding /Identity-H ` +
      `/DescendantFonts [4 0 R] /ToUnicode 6 0 R >>`,
  );
  objects.push(
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FDEConfirm ` +
      `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
      `/FontDescriptor 5 0 R /DW 1000 /W [1 95 500] >>`,
  );
  objects.push(
    `<< /Type /FontDescriptor /FontName /FDEConfirm /Flags 6 /FontBBox [0 -200 1000 900] ` +
      `/ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>`,
  );
  objects.push(
    `<< /Length ${Buffer.byteLength(TO_UNICODE_CMAP, "utf8")} >>\nstream\n${TO_UNICODE_CMAP}\nendstream`,
  );

  pages.forEach((page, index) => {
    const pageNo = 7 + index * 3;
    const contentNo = pageNo + 1;
    const imageNo = pageNo + 2;
    const stream = contentStream(page);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT} ${A4_HEIGHT_PT}] ` +
        `/Resources << /XObject << /Im1 ${imageNo} 0 R >> /Font << /F1 3 0 R >> >> ` +
        `/Contents ${contentNo} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
    objects.push({
      prefix:
        `<< /Type /XObject /Subtype /Image /Width ${page.imageWidth} /Height ${page.imageHeight} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      body: page.jpeg,
    });
  });

  objects.push(
    `<< /Title ${infoString(meta.title)} /Author ${infoString(meta.author ?? "FDE 技术交付中心")} ` +
      `/Creator ${infoString(meta.creator ?? "FDE Quote System")} /Producer ${infoString("FDE Quote System")} >>`,
  );

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let cursor = chunks[0].length;

  objects.forEach((object, index) => {
    const number = index + 1;
    let body: Buffer;
    if (typeof object === "string") {
      body = Buffer.from(`${number} 0 obj\n${object}\nendobj\n`, "utf8");
    } else {
      body = Buffer.concat([
        Buffer.from(`${number} 0 obj\n${object.prefix}`, "utf8"),
        object.body,
        Buffer.from("\nendstream\nendobj\n", "utf8"),
      ]);
    }
    offsets.push(cursor);
    chunks.push(body);
    cursor += body.length;
  });

  const xrefStart = cursor;
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (const offset of offsets) xref.push(`${offset.toString().padStart(10, "0")} 00000 n \n`);
  xref.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\n` +
      `startxref\n${xrefStart}\n%%EOF\n`,
  );
  chunks.push(Buffer.from(xref.join(""), "utf8"));
  return Buffer.concat(chunks);
}

/** 提取所有未压缩（手工）stream 内容：测试与自检用。 */
export function extractStreams(pdf: Buffer): string[] {
  const text = pdf.toString("latin1");
  const streams: string[] = [];
  const regex = /stream\r?\n([\s\S]*?)\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text))) streams.push(match[1]);
  return streams;
}

/** 抽取文本层内容（按 <hex> Tj 解码）；DCTDecode 图像流不会被识别为文本。 */
export function extractPdfText(pdf: Buffer): string {
  const parts: string[] = [];
  for (const stream of extractStreams(pdf)) {
    const regex = /<([0-9A-Fa-f]+)> Tj/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(stream))) {
      const hex = match[1];
      const decoded: string[] = [];
      for (let index = 0; index + 4 <= hex.length; index += 4) {
        decoded.push(String.fromCharCode(parseInt(hex.slice(index, index + 4), 16)));
      }
      parts.push(decoded.join(""));
    }
  }
  return parts.join("\n");
}

export function deflateTextStream(text: string): Buffer {
  return deflateSync(Buffer.from(text, "utf8"));
}
