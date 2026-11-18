import path from "node:path";
import { open } from "node:fs/promises";
import { createRequire as makeRequire } from "node:module";
import { inflateRawSync } from "node:zlib";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import {
  MAX_DOCUMENT_BYTES,
  MAX_SPREADSHEET_CELLS,
  MAX_SPREADSHEET_RANGE_CELLS,
  PARSER_VERSION,
} from "./documentParserConstants";

const localRequire = makeRequire(import.meta.url);
const localChineseOcr = localRequire("@tesseract.js-data/chi_sim") as {
  code: string;
  gzip: boolean;
  langPath: string;
};

export { PARSER_VERSION };
export const MAX_EXTRACTED_CHARACTERS = 300_000;

export type ParsedDocument = {
  text: string;
  parserType: string;
  confidence: number | null;
  pageCount: number | null;
  sheetNames: string[] | null;
  locators: Array<Record<string, unknown>>;
  requiresReview: boolean;
};

const NUL_RE = new RegExp(String.fromCharCode(0), "g");

function bounded(text: string) {
  return text.replace(NUL_RE, "").slice(0, MAX_EXTRACTED_CHARACTERS);
}

async function recognizeImage(input: string | Buffer) {
  // chi_sim also includes Latin glyphs, so mixed Chinese/English documents stay offline.
  // esbuild 打包后 tesseract 默认的 workerPath 相对错位，显式指向 node_modules 内真实 worker。
  const worker = await createWorker(localChineseOcr.code, 1, {
    langPath: localChineseOcr.langPath,
    gzip: localChineseOcr.gzip,
    workerPath: localRequire.resolve(
      "tesseract.js/src/worker-script/node/index.js"
    ),
    workerBlobURL: false,
  });
  try {
    const result = await worker.recognize(input);
    return {
      text: result.data.text,
      confidence: Math.round(result.data.confidence),
    };
  } finally {
    await worker.terminate();
  }
}

async function parseImage(bytes: Buffer): Promise<ParsedDocument> {
  const image = await loadImage(bytes);
  if (image.width * image.height > 25_000_000)
    throw new Error("IMAGE_PIXEL_LIMIT");
  const result = await recognizeImage(bytes);
  const text = bounded(result.text);
  return {
    text,
    parserType: "image_ocr",
    confidence: result.confidence,
    pageCount: 1,
    sheetNames: null,
    locators: [{ kind: "image", block: 0, start: 0, end: text.length }],
    requiresReview: result.confidence < 75,
  };
}

async function parseDocx(bytes: Buffer): Promise<ParsedDocument> {
  const result = await mammoth.extractRawText({ buffer: bytes });
  const paragraphs = result.value
    .split(/\n+/)
    .map(v => v.trim())
    .filter(Boolean);
  let offset = 0;
  const locators = paragraphs.map((paragraph, index) => {
    const start = offset;
    offset += paragraph.length + 1;
    return {
      kind: "docx",
      paragraph: index + 1,
      start,
      end: start + paragraph.length,
    };
  });
  return {
    text: bounded(paragraphs.join("\n")),
    parserType: "docx",
    confidence: null,
    pageCount: null,
    sheetNames: null,
    locators,
    requiresReview: false,
  };
}

const PPTX_MEMBER_RE = /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide[0-9]+\.xml)$/i;
const PPTX_SLIDE_RE = /^ppt\/slides\/slide([0-9]+)\.xml$/i;
const MAX_PPTX_SLIDES = 300;
const MAX_PPTX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

/**
 * 只按需解压中央目录中匹配的条目：上传文件不可信，必须限制 ZIP 解压总量，
 * 避免图片占满的 PPT 或 zip bomb 拖垮解析进程。
 */
function readPptxMembers(bytes: Buffer): Map<string, Buffer> {
  const endOffset = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endOffset < 0 || endOffset + 22 > bytes.length)
    throw new Error("DOCUMENT_FILE_TYPE_MISMATCH");
  const count = bytes.readUInt16LE(endOffset + 10);
  let cursor = bytes.readUInt32LE(endOffset + 16);
  const members = new Map<string, Buffer>();
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50)
      throw new Error("DOCUMENT_PPTX_INVALID");
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!PPTX_MEMBER_RE.test(name)) continue;
    total += uncompressedSize;
    if (total > MAX_PPTX_UNCOMPRESSED_BYTES)
      throw new Error("DOCUMENT_PPTX_TOO_LARGE");
    if (
      localOffset + 30 > bytes.length ||
      bytes.readUInt32LE(localOffset) !== 0x04034b50
    )
      throw new Error("DOCUMENT_PPTX_INVALID");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    if (start + compressedSize > bytes.length)
      throw new Error("DOCUMENT_PPTX_INVALID");
    const payload = bytes.subarray(start, start + compressedSize);
    if (method === 0) members.set(name, Buffer.from(payload));
    else if (method === 8)
      members.set(name, inflateRawSync(payload, {
        // 声明大小不可信：以中央目录为准再加余量，超出即解压失败。
        maxOutputLength: Math.max(uncompressedSize, 1) + 4096,
      }));
  }
  return members;
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
};

function decodeXmlEntities(text: string) {
  return text.replace(
    /&(?:#([0-9]+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g,
    (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number(decimal));
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      return (name && XML_ENTITIES[name]) ?? match;
    }
  );
}

/** 按 DrawingML 段落取文本 run：a:t 是文字，a:br 是段内换行。 */
function slideParagraphs(xml: string) {
  return xml
    .split(/<\/a:p>/)
    .map(chunk => {
      const runs = chunk.match(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>|<a:br[^>]*\/>/g) ?? [];
      let text = "";
      for (const run of runs) {
        if (/^<a:br/.test(run)) {
          text += "\n";
          continue;
        }
        text += decodeXmlEntities(
          run.replace(/<a:t(?:\s[^>]*)?>/, "").replace(/<\/a:t>$/, "")
        );
      }
      // PowerPoint 用纵向制表符表示段内换行（用字符串替换避免正则里的控制字符，语义等价）。
      return text.replaceAll("\u000b", "\n");
    })
    .map(text => text.trim())
    .filter(Boolean);
}

/** 以 presentation.xml + rels 的 rId 顺序为准；缺失时退回 slideN 数字排序。 */
function pptxSlideOrder(members: Map<string, Buffer>) {
  const presentation = members.get("ppt/presentation.xml")?.toString("utf8") ?? "";
  const rels = members.get("ppt/_rels/presentation.xml.rels")?.toString("utf8") ?? "";
  const targets = new Map<string, string>();
  for (const tag of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) targets.set(id, target.replace(/^\/+/, ""));
  }
  const ordered = (presentation.match(/<p:sldId\b[^>]*>/g) ?? [])
    .map(tag => /\br:id="([^"]+)"/.exec(tag)?.[1])
    .filter((id): id is string => Boolean(id))
    .map(id => targets.get(id))
    .filter((target): target is string => Boolean(target))
    .map(target => (target.startsWith("ppt/") ? target : `ppt/${target}`))
    .filter(name => members.has(name));
  if (ordered.length > 0) return ordered;
  return [...members.keys()]
    .filter(name => PPTX_SLIDE_RE.test(name))
    .sort((left, right) => {
      const leftIndex = Number(PPTX_SLIDE_RE.exec(left)?.[1] ?? 0);
      const rightIndex = Number(PPTX_SLIDE_RE.exec(right)?.[1] ?? 0);
      return leftIndex - rightIndex;
    });
}

async function parsePptx(bytes: Buffer): Promise<ParsedDocument> {
  const members = readPptxMembers(bytes);
  const slides = pptxSlideOrder(members);
  if (slides.length === 0) throw new Error("DOCUMENT_FILE_TYPE_MISMATCH");
  if (slides.length > MAX_PPTX_SLIDES)
    throw new Error("DOCUMENT_PPTX_TOO_LARGE");
  let offset = 0;
  const blocks: string[] = [];
  const locators: Array<Record<string, unknown>> = [];
  slides.forEach((name, index) => {
    const lines = slideParagraphs(members.get(name)?.toString("utf8") ?? "");
    const text = lines.join("\n");
    if (!text) return;
    blocks.push(text);
    locators.push({ kind: "pptx", slide: index + 1, start: offset, end: offset + text.length });
    offset += text.length + 2;
  });
  return {
    text: bounded(blocks.join("\n\n")),
    parserType: "pptx",
    confidence: null,
    pageCount: slides.length,
    sheetNames: null,
    locators,
    requiresReview: false,
  };
}

async function parseSpreadsheet(bytes: Buffer): Promise<ParsedDocument> {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: "buffer",
      cellText: true,
      cellDates: true,
      sheetStubs: true,
    });
  } catch {
    throw new Error("SPREADSHEET_INVALID");
  }
  let offset = 0;
  let actualCells = 0;
  let rangeCells = 0;
  const lines: string[] = [];
  const locators: Array<Record<string, unknown>> = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const ref = sheet["!ref"];
    if (ref) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}(:[A-Z]{1,3}[1-9]\d{0,6})?$/.test(ref))
        throw new Error("SPREADSHEET_INVALID");
      const range = XLSX.utils.decode_range(ref);
      if (
        range.s.r > range.e.r ||
        range.s.c > range.e.c ||
        range.e.r >= 1_048_576 ||
        range.e.c >= 16_384
      )
        throw new Error("SPREADSHEET_INVALID");
      rangeCells += (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
      if (rangeCells > MAX_SPREADSHEET_RANGE_CELLS)
        throw new Error("SPREADSHEET_RANGE_LIMIT");
    }

    // !ref is untrusted metadata. Visit stored cells only, including blank/style
    // stubs in the resource budget, rather than walking every empty coordinate.
    const entries: Array<{
      address: string;
      r: number;
      c: number;
      value: string;
    }> = [];
    for (const address in sheet) {
      if (address.startsWith("!") || !Object.hasOwn(sheet, address)) continue;
      if (++actualCells > MAX_SPREADSHEET_CELLS)
        throw new Error("SPREADSHEET_CELL_LIMIT");
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address))
        throw new Error("SPREADSHEET_INVALID");
      const position = XLSX.utils.decode_cell(address);
      if (position.r >= 1_048_576 || position.c >= 16_384)
        throw new Error("SPREADSHEET_INVALID");
      const value = sheet[address]?.w ?? sheet[address]?.v;
      if (value === undefined || value === null || String(value).trim() === "")
        continue;
      entries.push({ address, ...position, value: String(value) });
    }
    entries.sort((a, b) => a.r - b.r || a.c - b.c);
    for (let index = 0; index < entries.length;) {
      const first = entries[index];
      let last = first;
      const cells: string[] = [];
      while (index < entries.length && entries[index].r === first.r) {
        last = entries[index++];
        cells.push(`${last.address}: ${last.value}`);
      }
      const line = `[${sheetName}] ${cells.join(" | ")}`.replace(NUL_RE, "");
      lines.push(line);
      locators.push({
        kind: "spreadsheet",
        sheet: sheetName,
        start: offset,
        end: offset + line.length,
        range: `${first.address}:${last.address}`,
      });
      offset += line.length + 1;
    }
  }
  return {
    text: bounded(lines.join("\n")),
    parserType: "spreadsheet",
    confidence: null,
    pageCount: null,
    sheetNames: workbook.SheetNames,
    locators,
    requiresReview: false,
  };
}

async function parsePdf(bytes: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    // The child stdout carries one JSON response; PDF.js diagnostics must not
    // corrupt that protocol when a malformed document is rejected.
    verbosity: 0,
    useSystemFonts: true,
  });
  try {
    const pdf = await task.promise;
    const pageCount = pdf.numPages;
    if (pageCount > 50) throw new Error("PDF_PAGE_LIMIT");
    const pages: string[] = [];
    const locators: Array<Record<string, unknown>> = [];
    const ocrConfidences: number[] = [];
    let ocrPages = 0;
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let pageText = content.items
        .map(item => ("str" in item ? item.str : ""))
        .join(" ")
        .trim();
      if (pageText.length < 20 && ocrPages < 30) {
        const viewport = page.getViewport({ scale: 1.5 });
        if (Math.ceil(viewport.width) * Math.ceil(viewport.height) > 25_000_000)
          throw new Error("IMAGE_PIXEL_LIMIT");
        const canvas = createCanvas(
          Math.ceil(viewport.width),
          Math.ceil(viewport.height)
        );
        await page.render({
          canvasContext: canvas.getContext("2d") as unknown as Parameters<typeof page.render>[0]["canvasContext"],
          viewport,
        } as unknown as Parameters<typeof page.render>[0]).promise;
        const ocr = await recognizeImage(canvas.toBuffer("image/png"));
        pageText = ocr.text.trim();
        ocrConfidences.push(ocr.confidence);
        ocrPages++;
      }
      const start = pages.join("\n\n").length + (pages.length ? 2 : 0);
      pages.push(pageText);
      locators.push({
        kind: "pdf",
        page: pageNumber,
        start,
        end: start + pageText.length,
      });
    }
    const confidence = ocrConfidences.length
      ? Math.round(
          ocrConfidences.reduce((a, b) => a + b, 0) / ocrConfidences.length
        )
      : null;
    return {
      text: bounded(pages.join("\n\n")),
      parserType: ocrPages ? "pdf_text_ocr" : "pdf_text",
      confidence,
      pageCount,
      sheetNames: null,
      locators,
      requiresReview: confidence !== null && confidence < 75,
    };
  } finally {
    await task.destroy();
  }
}

async function readDocumentBytes(filePath: string, spreadsheet: boolean) {
  try {
    const file = await open(filePath, "r");
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error("DOCUMENT_FILE_INVALID");
      if (info.size > MAX_DOCUMENT_BYTES)
        throw new Error("DOCUMENT_FILE_TOO_LARGE");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > MAX_DOCUMENT_BYTES)
          throw new Error("DOCUMENT_FILE_TOO_LARGE");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      !spreadsheet ||
      (error instanceof Error && error.message.startsWith("DOCUMENT_FILE_"))
    )
      throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error("SPREADSHEET_MISSING");
    if (code === "EPERM" || code === "EACCES")
      throw new Error("SPREADSHEET_DENIED");
    throw new Error("SPREADSHEET_READ_FAILED");
  }
}

function hasFileSignature(extension: string, bytes: Buffer) {
  const starts = (...values: number[]) =>
    values.every((value, index) => bytes[index] === value);
  switch (extension) {
    case ".pdf":
      return starts(0x25, 0x50, 0x44, 0x46);
    case ".docx":
    case ".xlsx":
    case ".pptx":
      return starts(0x50, 0x4b, 0x03, 0x04);
    case ".xls":
      return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    case ".png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case ".jpg":
    case ".jpeg":
      return starts(0xff, 0xd8, 0xff);
    case ".webp":
      return (
        starts(0x52, 0x49, 0x46, 0x46) &&
        bytes.toString("ascii", 8, 12) === "WEBP"
      );
    default:
      return false;
  }
}

export async function parseDocumentFile(
  filePath: string
): Promise<ParsedDocument> {
  const extension = path.extname(filePath).toLowerCase();
  if (
    ![
      ".pdf",
      ".docx",
      ".pptx",
      ".xls",
      ".xlsx",
      ".png",
      ".jpg",
      ".jpeg",
      ".webp",
    ].includes(extension)
  )
    throw new Error("UNSUPPORTED_FILE_TYPE");
  const spreadsheet = extension === ".xls" || extension === ".xlsx";
  const bytes = await readDocumentBytes(filePath, spreadsheet);
  // SheetJS and image decoders can accept other formats; enforce the declared
  // upload type before invoking any decoder, including for old attachments.
  if (!hasFileSignature(extension, bytes))
    throw new Error(
      spreadsheet ? "SPREADSHEET_INVALID" : "DOCUMENT_FILE_TYPE_MISMATCH"
    );
  if (extension === ".docx") return parseDocx(bytes);
  if (extension === ".pptx") return parsePptx(bytes);
  if (extension === ".pdf") return parsePdf(bytes);
  if (spreadsheet) return parseSpreadsheet(bytes);
  return parseImage(bytes);
}
