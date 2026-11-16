import path from "node:path";
import { build } from "esbuild";
import * as XLSX from "xlsx";

export async function buildParserWorker(directory: string) {
  const outfile = path.join(directory, "parser.mjs");
  await build({
    entryPoints: ["api/workers/documentParserChild.ts"], bundle: true, platform: "node", format: "esm", outfile,
    external: ["@napi-rs/canvas", "@napi-rs/canvas-*", "pdfjs-dist", "tesseract.js", "@tesseract.js-data/*"],
    banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
  });
  return outfile;
}

/** Rewrite worksheet XML after serialization so huge dimensions never reach
 * SheetJS's writer, which also walks the declared range. Fixtures stay tiny. */
export function rewriteWorksheetXml(
  bytes: Buffer,
  transform: (xml: string) => string,
  sheetNumber = 1
): Buffer {
  const zip = XLSX.CFB.read(bytes, { type: "buffer" });
  const entry = XLSX.CFB.find(zip, `/xl/worksheets/sheet${sheetNumber}.xml`) as {
    content: Uint8Array;
    size: number;
  } | null;
  if (!entry) throw new Error("Fixture worksheet missing");
  entry.content = Buffer.from(transform(Buffer.from(entry.content).toString("utf8")));
  entry.size = entry.content.length;
  return Buffer.from(XLSX.CFB.write(zip, { type: "buffer", fileType: "zip", compression: true }));
}

export function workbookBytes(bookType: "xlsx" | "xls"): Buffer {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["重复文字"], [], ["00123", "先核对\n再提交", new Date(2026, 0, 2)],
  ], { dateNF: "yyyy-mm-dd" });
  XLSX.utils.book_append_sheet(book, sheet, "需求");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["重复文字"], ["客户要求保留编号"]]), "范围");
  return XLSX.write(book, { type: "buffer", bookType });
}
