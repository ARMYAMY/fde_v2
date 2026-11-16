import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as XLSX from "xlsx";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { parseInChildProcess } from "../../api/services/documentParserProcess";
import { buildParserWorker, rewriteWorksheetXml, workbookBytes } from "../support/excelWorkbook";
import { MAX_DOCUMENT_BYTES } from "../../api/services/documentParserConstants";

const root = path.join(process.env.FDE_TEST_ROOT!, "excel-" + randomUUID());
beforeAll(async () => {
  fs.mkdirSync(root);
  vi.stubEnv("PROJECT_DOCUMENT_PARSER_PATH", await buildParserWorker(root));
});
afterAll(() => vi.unstubAllEnvs());
describe("Excel through the bundled worker", () => {
  it.each(["xls", "xlsx"] as const)("preserves sheet, row, formatted values and embedded newlines in %s", async ext => {
    const filename = path.join(root, "example." + ext);
    fs.writeFileSync(filename, workbookBytes(ext));
    const result = await parseInChildProcess(filename);
    expect(result.sheetNames).toEqual(["需求", "范围"]);
    expect(result.text).toContain("A3: 00123 | B3: 先核对\n再提交 | C3: 2026-01-02");
    const row = result.locators.find(item => item.sheet === "范围" && item.range === "A2:A2")!;
    expect(result.text.slice(Number(row.start), Number(row.end))).toBe("[范围] A2: 客户要求保留编号");
  });
  it("distinguishes a missing file, damaged workbook and oversized sheet", async () => {
    await expect(parseInChildProcess(path.join(root, "missing.xlsx"))).rejects.toThrow("SPREADSHEET_MISSING");
    const bad = path.join(root, "broken.xlsx");
    fs.writeFileSync(bad, Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
    await expect(parseInChildProcess(bad)).rejects.toThrow("SPREADSHEET_INVALID");
    const big = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(big, XLSX.utils.aoa_to_sheet(Array.from({ length: 501 }, () => Array(100).fill(1))), "大表");
    const filename = path.join(root, "large.xlsx");
    fs.writeFileSync(filename, XLSX.write(big, { type: "buffer", bookType: "xlsx" }));
    await expect(parseInChildProcess(filename)).rejects.toThrow("SPREADSHEET_CELL_LIMIT");
  }, 30_000);

  it("rejects a tiny sparse XLSX declaring the full Excel grid before iterating it", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["one actual cell"]]), "Sparse");
    const bytes = rewriteWorksheetXml(
      XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true }),
      xml => xml.replace(/<dimension ref="[^"]*"\s*\/>/, '<dimension ref="A1:XFD1048576"/>')
    );
    expect(bytes.byteLength).toBeLessThan(10_000);
    const filename = path.join(root, "sparse-full-grid.xlsx");
    fs.writeFileSync(filename, bytes);
    await expect(parseInChildProcess(filename, { timeoutMs: 2000 })).rejects.toThrow("SPREADSHEET_RANGE_LIMIT");
  });

  it("sums declared area across sheets and visits only actual cells within an allowed sparse range", async () => {
    const book = XLSX.utils.book_new();
    for (const name of ["First", "Second"])
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["one actual cell"]]), name);
    const original = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    const setRange = (range: string) => (xml: string) => xml.replace(/<dimension ref="[^"]*"\s*\/>/, `<dimension ref="${range}"/>`);
    const allowed = path.join(root, "allowed-sparse.xlsx");
    fs.writeFileSync(allowed, rewriteWorksheetXml(original, setRange("A1:A900000")));
    const result = await parseInChildProcess(allowed, { timeoutMs: 2000 });
    expect(result.text).toBe("[First] A1: one actual cell\n[Second] A1: one actual cell");
    expect(result.locators).toHaveLength(2);

    const rejected = path.join(root, "area-across-sheets.xlsx");
    fs.writeFileSync(rejected, rewriteWorksheetXml(
      rewriteWorksheetXml(original, setRange("A1:A600000")), setRange("A1:A600000"), 2
    ));
    await expect(parseInChildProcess(rejected, { timeoutMs: 2000 })).rejects.toThrow("SPREADSHEET_RANGE_LIMIT");
  });

  it("counts stored blank and styled cells, not just nonempty values", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["one actual cell"]]), "Blank");
    const bytes = rewriteWorksheetXml(XLSX.write(book, { type: "buffer", bookType: "xlsx" }), xml =>
      xml.replace(/<dimension ref="[^"]*"\s*\/>/, '<dimension ref="A1:A50001"/>')
        .replace(/<sheetData>[\s\S]*?<\/sheetData>/, `<sheetData>${Array.from({ length: 50_001 }, (_, row) =>
          `<row r="${row + 1}"><c r="A${row + 1}" s="0"/></row>`).join("")}</sheetData>`)
    );
    const filename = path.join(root, "blank-cells.xlsx");
    fs.writeFileSync(filename, bytes);
    await expect(parseInChildProcess(filename, { timeoutMs: 3000 })).rejects.toThrow("SPREADSHEET_CELL_LIMIT");
  });

  it("enforces file size before reading a workbook and rejects disguised CSV", async () => {
    const oversized = path.join(root, "oversized.xlsx");
    const descriptor = fs.openSync(oversized, "wx");
    try { fs.ftruncateSync(descriptor, MAX_DOCUMENT_BYTES + 1); }
    finally { fs.closeSync(descriptor); }
    await expect(parseInChildProcess(oversized, { timeoutMs: 2000 })).rejects.toThrow("DOCUMENT_FILE_TOO_LARGE");
    for (const extension of ["xls", "xlsx"]) {
      const filename = path.join(root, `disguised.${extension}`);
      fs.writeFileSync(filename, "Seats,Months\n30,24");
      await expect(parseInChildProcess(filename, { timeoutMs: 2000 })).rejects.toThrow("SPREADSHEET_INVALID");
    }
  });
});
