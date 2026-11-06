import path from "node:path";
import { readFile } from "node:fs/promises";
import { createRequire as makeRequire } from "node:module";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import { PARSER_VERSION } from "./documentParserConstants";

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

function bounded(text: string) {
  return text.replace(/\u0000/g, "").slice(0, MAX_EXTRACTED_CHARACTERS);
}

async function recognizeImage(input: string | Buffer) {
  // chi_sim also includes Latin glyphs, so mixed Chinese/English documents stay offline.
  const worker = await createWorker(localChineseOcr.code, 1, {
    langPath: localChineseOcr.langPath,
    gzip: localChineseOcr.gzip,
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

async function parseImage(filePath: string): Promise<ParsedDocument> {
  const image = await loadImage(filePath);
  if (image.width * image.height > 25_000_000)
    throw new Error("IMAGE_PIXEL_LIMIT");
  const result = await recognizeImage(filePath);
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

async function parseDocx(filePath: string): Promise<ParsedDocument> {
  const result = await mammoth.extractRawText({ path: filePath });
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

async function parseSpreadsheet(filePath: string): Promise<ParsedDocument> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error("SPREADSHEET_MISSING");
    if (code === "EPERM" || code === "EACCES") throw new Error("SPREADSHEET_DENIED");
    throw new Error("SPREADSHEET_READ_FAILED");
  }
  let workbook: XLSX.WorkBook;
  try {
    // SheetJS also accepts plain text as CSV. Only parse the workbook formats
    // accepted by the upload endpoint, including when retrying an old attachment.
    const signature = path.extname(filePath).toLowerCase() === ".xlsx"
      ? [0x50, 0x4b, 0x03, 0x04] : [0xd0, 0xcf, 0x11, 0xe0];
    if (!signature.every((value, index) => bytes[index] === value)) throw new Error();
    workbook = XLSX.read(bytes, { type: "buffer", cellText: true, cellDates: true });
  } catch {
    throw new Error("SPREADSHEET_INVALID");
  }
  let offset = 0;
  let nonEmpty = 0;
  const lines: string[] = [];
  const locators: Array<Record<string, unknown>> = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet?.["!ref"]) continue;
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    for (let row = range.s.r; row <= range.e.r; row++) {
      const cells: string[] = [];
      let first = -1;
      let last = -1;
      for (let col = range.s.c; col <= range.e.c; col++) {
        const address = XLSX.utils.encode_cell({ r: row, c: col });
        const value = sheet[address]?.w ?? sheet[address]?.v;
        if (
          value === undefined ||
          value === null ||
          String(value).trim() === ""
        )
          continue;
        nonEmpty++;
        if (nonEmpty > 50_000) throw new Error("SPREADSHEET_CELL_LIMIT");
        if (first < 0) first = col;
        last = col;
        cells.push(`${address}: ${String(value)}`);
      }
      if (cells.length) {
        const line = `[${sheetName}] ${cells.join(" | ")}`.replace(/\u0000/g, "");
        lines.push(line);
        locators.push({
          kind: "spreadsheet",
          sheet: sheetName,
          start: offset,
          end: offset + line.length,
          range: `${XLSX.utils.encode_col(first)}${row + 1}:${XLSX.utils.encode_col(last)}${row + 1}`,
        });
        offset += line.length + 1;
      }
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

async function parsePdf(filePath: string): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(filePath)),
    // The child stdout carries one JSON response; PDF.js diagnostics must not
    // corrupt that protocol when a malformed document is rejected.
    verbosity: 0,
    useSystemFonts: true,
  });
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
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height)
      );
      await page.render({
        canvasContext: canvas.getContext("2d") as any,
        viewport,
      } as any).promise;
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
  await task.destroy();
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
}

export async function parseDocumentFile(
  filePath: string
): Promise<ParsedDocument> {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".docx") return parseDocx(filePath);
  if (extension === ".pdf") return parsePdf(filePath);
  if ([".xls", ".xlsx"].includes(extension)) return parseSpreadsheet(filePath);
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(extension))
    return parseImage(filePath);
  throw new Error("UNSUPPORTED_FILE_TYPE");
}
