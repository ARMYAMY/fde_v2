import path from "node:path";
import { open } from "node:fs/promises";
import { createRequire as makeRequire } from "node:module";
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
  if (extension === ".pdf") return parsePdf(bytes);
  if (spreadsheet) return parseSpreadsheet(bytes);
  return parseImage(bytes);
}
