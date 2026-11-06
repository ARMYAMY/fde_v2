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

export function workbookBytes(bookType: "xlsx" | "xls"): Buffer {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["重复文字"], [], ["00123", "先核对\n再提交", new Date(2026, 0, 2)],
  ], { dateNF: "yyyy-mm-dd" });
  XLSX.utils.book_append_sheet(book, sheet, "需求");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["重复文字"], ["客户要求保留编号"]]), "范围");
  return XLSX.write(book, { type: "buffer", bookType });
}
