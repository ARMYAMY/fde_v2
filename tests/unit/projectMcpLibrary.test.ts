import { describe, expect, it } from "vitest";
import { decodeLibraryText } from "../../api/core/project/libraryText";
import { segmentLocators, textSegment } from "../../domain/project/projectMcpLibrary";

describe("MCP library text ranges", () => {
  it("keeps half-open UTF-16 offsets and makes progress even for a one-unit limit", () => {
    const text = "甲😀乙";
    expect(textSegment(text, 0, 2)).toEqual({
      text: "甲", start: 0, end: 1, done: false, nextOffset: 1,
    });
    expect(textSegment(text, 1, 1)).toEqual({
      text: "😀", start: 1, end: 3, done: false, nextOffset: 3,
    });
    expect(textSegment(text, 3, 10)).toEqual({
      text: "乙", start: 3, end: 4, done: true, nextOffset: null,
    });
    for (const offset of [-1, 2, 5]) expect(textSegment(text, offset, 2)).toBeNull();
  });

  it("accepts the end position, including an empty document", () => {
    for (const text of ["", "结束🧩"]) {
      expect(textSegment(text, text.length, 1)).toEqual({
        text: "", start: text.length, end: text.length, done: true, nextOffset: null,
      });
    }
  });

  it("reassembles large Chinese text beyond the preview limit without splitting a pair", () => {
    const source = "资料🧩\r\n𝄞e\u0301".repeat(32_000) + "结束";
    const parts: string[] = [];
    let position = 0;
    while (position < source.length) {
      const part = textSegment(source, position, 4093)!;
      expect(part.start).toBe(position);
      expect(part.end).toBeGreaterThan(position);
      expect(part.text).toBe(source.slice(position, part.end));
      expect(part.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
      expect(part.done).toBe(part.end === source.length);
      expect(part.nextOffset).toBe(part.done ? null : part.end);
      parts.push(part.text);
      position = part.end;
    }
    expect(parts.join("")).toBe(source);
  });
});

describe("MCP library extraction locators", () => {
  it("selects overlapping source ranges and projects only public locator fields", () => {
    const expected = [
      { kind: "pdf", page: 2, start: 1, end: 5 },
      { kind: "docx", paragraph: 3, start: 4, end: 7 },
      { kind: "pptx", slide: 4, start: 6, end: 9 },
      { kind: "spreadsheet", sheet: "合成表", range: "A1:B1", start: 7, end: 10 },
      { kind: "image", block: 0, start: 2, end: 9 },
      { kind: "text", start: 4, end: 8 },
    ];
    const items = [
      { kind: "text", start: 0, end: 4 },
      ...expected.map(item => ({ ...item, storageKey: "not-public", extra: { token: "fixture" } })),
      { kind: "text", start: 8, end: 9 },
      { kind: "text", start: 6, end: 6 },
      { kind: "pdf", page: -1, start: 4, end: 6 },
      { kind: "unknown", start: 4, end: 8 },
      null,
    ];
    expect(segmentLocators({ items }, 4, 8)).toEqual({
      locators: expected, locatorsTruncated: false,
    });
  });

  it("keeps legacy unpositioned references on the first segment only", () => {
    const sheet = { kind: "spreadsheet", sheet: "旧表", range: "A2" };
    const image = { kind: "image", block: 0, bbox: [1, 2, 3, 4] };
    const legacy = { items: [sheet, { ...image, internal: "fixture" }] };
    expect(segmentLocators(legacy, 0, 3).locators).toEqual([sheet, image]);
    expect(segmentLocators(legacy, 3, 6).locators).toEqual([]);
    for (const value of [null, {}, { items: "bad" }]) {
      expect(segmentLocators(value, 0, 6)).toEqual({ locators: [], locatorsTruncated: false });
    }
  });

  it("reports truncation only when more than 50 matching locators exist", () => {
    const items = Array.from({ length: 51 }, (_, i) => ({
      kind: "pdf", page: i + 1, start: i, end: i + 1,
    }));
    const locators = items.slice(0, 50);
    expect(segmentLocators({ items }, 0, 50)).toEqual({ locators, locatorsTruncated: false });
    expect(segmentLocators({ items }, 0, 51)).toEqual({ locators, locatorsTruncated: true });
  });
});

describe("MCP library original text decoding", () => {
  it("decodes UTF-8 and BOM-marked UTF-16 in either order without normalizing text", () => {
    const text = "# 原文🧩\r\n\t表格\fe\u0301\n";
    const marked = "\uFEFF" + text;
    for (const bytes of [
      Buffer.from(text), Buffer.from(marked),
      Buffer.from(marked, "utf16le"), Buffer.from(marked, "utf16le").swap16(),
    ]) {
      expect(decodeLibraryText(bytes)).toBe(text);
    }
  });

  it("rejects malformed encodings and binary control characters", () => {
    for (const bytes of [
      Buffer.from([0xe4, 0xb8]), Buffer.from([0xff, 0xfe, 0x41]),
      Buffer.from([0xfe, 0xff, 0xd8, 0x00]), Buffer.from("伪正文\0"),
      Buffer.from("PK\x03\x04"), Buffer.from("\uFEFF含\x1b控制符", "utf16le"),
    ]) {
      expect(decodeLibraryText(bytes)).toBeNull();
    }
  });
});
