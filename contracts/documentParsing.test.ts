import { describe, expect, it } from "vitest";
import { INVALID_PDF_CODE, INVALID_PDF_MESSAGE, isInvalidPdfStructure } from "./documentParsing";

describe("invalid PDF failure classification", () => {
  it.each(["Invalid PDF structure.", "Invalid PDF structure", " invalid pdf structure. ", INVALID_PDF_CODE, new Error("Invalid PDF structure.")])("recognizes the stable code and exact historical PDF.js error", error => {
    expect(isInvalidPdfStructure(error)).toBe(true);
  });
  it.each([undefined, null, 123, {}, "DOCUMENT_PARSE_TIMEOUT", new Error("temporary file read failure"), "PDF password required", "SQLITE_BUSY"])('does not suppress retries for unrelated errors', error => {
    expect(isInvalidPdfStructure(error)).toBe(false);
  });
  it("tells users how to replace invalid input without losing their original", () => {
    expect(INVALID_PDF_MESSAGE).toContain("原文件已保留");
    expect(INVALID_PDF_MESSAGE).toContain("重新导出");
  });
});
