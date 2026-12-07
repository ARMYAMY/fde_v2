import { beforeAll, describe, expect, it, vi } from "vitest";
import { extractProjectCandidates } from "../../api/application/project-ai/extractCandidates";
import type { CandidateSourceExtraction } from "../../db/repositories/project-ai/candidateRepository";
import {
  candidateReviewPayload,
  handleCandidateExtractJob,
  quoteExists,
} from "../../api/services/projectMemoryAi";

// Capture the production locator at the worker boundary, where the old service
// supplies its private function, without invoking storage or a model.
vi.mock("../../api/application/project-ai/extractCandidates", () => ({
  extractProjectCandidates: vi.fn(),
}));

function extraction(
  parserType: string,
  contentText: string | null,
  locatorJson: CandidateSourceExtraction["locatorJson"] = null,
): CandidateSourceExtraction {
  return {
    id: 1, sourceDocumentId: 1, version: 1, status: "ready",
    parserType, parserVersion: "fixture", fileSha256: null, contentText, locatorJson,
    confidence: null, pageCount: null, sheetNamesJson: null, characterCount: contentText?.length ?? 0,
    requiresReview: 0, reviewedBy: null, reviewedAt: null, errorCode: null, errorMessage: null,
    createdAt: null, updatedAt: null,
  };
}

describe("project candidate evidence from the worker adapter", () => {
  let locate: Parameters<typeof extractProjectCandidates>[2]["resolveEvidenceLocator"];

  beforeAll(async () => {
    await handleCandidateExtractJob({ aiRunId: 1 }, async () => true);
    const calls = vi.mocked(extractProjectCandidates).mock.calls;
    expect(calls).toHaveLength(1);
    locate = calls[0][2].resolveEvidenceLocator;
  });

  it("uses the first literal occurrence and UTF-16 offsets into the original text", () => {
    const text = "🧩e\u0301｜证据；证据";
    const first = { kind: "docx", paragraph: 1, start: 0, end: 7 };
    const second = { kind: "docx", paragraph: 2, start: 8, end: 10 };
    expect(locate(extraction("docx", text, { items: [second, first] }), "证据")).toEqual(first);
    expect(locate(extraction("docx", text, { items: [second] }), "证据"))
      .toEqual({ kind: "text", start: 5, end: 7 });
    expect(locate(extraction("docx", text), "é")).toBeNull();
    expect(locate(extraction("text", null), "证据")).toBeNull();
  });

  it("matches only one normalized spreadsheet row and gives numeric offsets priority", () => {
    const first = { kind: "spreadsheet", sheet: "甲", range: "A1", start: 0, end: 3 };
    const second = { kind: "spreadsheet", sheet: "乙", range: "B1", start: 4, end: 7 };
    const source = extraction("spreadsheet", "Ａ　键\nＢ　键", { items: [second, first] });
    expect(locate(source, "  A\t键 ")).toEqual(first);
    expect(locate(source, "键")).toBeNull();
    expect(locate(source, "　\n")).toBeNull();
    expect(locate(source, "键 B")).toBeNull();
  });

  it("uses line position for legacy worksheet locators only when line and item counts match", () => {
    const first = { kind: "spreadsheet", sheet: "表", range: "A1" };
    const second = { kind: "spreadsheet", sheet: "表", range: "A2" };
    expect(locate(extraction("spreadsheet", "甲\n乙", { items: [first, second] }), "乙")).toEqual(second);
    expect(locate(extraction("spreadsheet", "甲\n乙\n丙", { items: [first, second] }), "乙")).toBeNull();
    expect(locate(extraction("spreadsheet", "甲\n甲", { items: [first, second] }), "甲")).toBeNull();
  });

  it("prefers literal text offsets for OCR, then falls back to the first image item or block zero", () => {
    const first = { kind: "image", block: 4 };
    const text = "拍摄：Ａ　乙";
    const source = extraction("image_ocr", text, { items: [first, { kind: "image", block: 9 }] });
    expect(locate(source, "Ａ　乙")).toEqual({ kind: "text", start: 3, end: 6 });
    expect(locate(source, "A 乙")).toEqual(first);
    expect(locate(extraction("image_ocr", text, {}), "A 乙")).toEqual({ kind: "image", block: 0 });
    expect(locate(source, "未出现")).toBeNull();
  });
});

describe("project candidate review compatibility", () => {
  it("normalizes NFKC and whitespace on both sides of evidence membership", () => {
    expect(quoteExists("　款项　Ａ\r\n e\u0301 期　", "  A\té　期 ")).toBe(true);
    expect(quoteExists("要求甲乙", "甲 乙")).toBe(false);
    expect(quoteExists("有正文", "　\n")).toBe(true);
  });

  it("omits only the top-level quote and locator while preserving the original payload and nested identity", () => {
    const metadata = { evidenceQuote: "内层字段" };
    const evidenceLocator = { kind: "text", start: 0, end: 2 };
    const payload = Object.freeze({ evidenceQuote: "原文", evidenceLocator, sourceDocumentId: 4, metadata, note: null });
    const display = candidateReviewPayload(payload);
    expect(display).toStrictEqual({ sourceDocumentId: 4, metadata, note: null });
    expect(display).not.toBe(payload);
    expect(display.metadata).toBe(metadata);
    expect(payload.evidenceQuote).toBe("原文");
    expect(payload.evidenceLocator).toBe(evidenceLocator);
  });
});
