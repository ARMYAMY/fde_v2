import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as XLSX from "xlsx";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { parseInChildProcess } from "../../api/services/documentParserProcess";
import { buildParserWorker, workbookBytes } from "../support/excelWorkbook";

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
});
