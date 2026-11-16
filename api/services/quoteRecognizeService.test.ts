import fs from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { recognizeRequirement } from "./quoteRecognizeService";
import * as parser from "./documentParserProcess";
import { buildParserWorker } from "../../tests/support/excelWorkbook";

const testRoot = path.resolve(import.meta.dirname, "../../.local/test-runs");
fs.mkdirSync(testRoot, { recursive: true });
const directory = fs.mkdtempSync(path.join(testRoot, "quote-recognize-"));
beforeAll(async () => {
  vi.stubEnv("PROJECT_DOCUMENT_PARSER_PATH", await buildParserWorker(directory));
}, 30_000);
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("quote document recognition", () => {
  it("extracts text from an uploaded plain-text requirement", async () => {
    const text = "客户需要 30 个席位，订阅 24 个月，包含实施培训。";
    const result = await recognizeRequirement({
      fileName: "需求.txt",
      dataBase64: Buffer.from(text, "utf8").toString("base64"),
    });
    expect(result.text).toBe(text);
    expect(result.parserType).toBe("text");
    expect(result.truncated).toBe(false);
  });

  it("rejects unsupported and empty files", async () => {
    await expect(recognizeRequirement({ fileName: "需求.exe", dataBase64: Buffer.from("x").toString("base64") })).rejects.toThrow(/暂不支持/);
    await expect(recognizeRequirement({ fileName: "空.txt", dataBase64: Buffer.from("   ").toString("base64") })).rejects.toThrow(/内容为空/);
  });
});

/** 生成最小可用 PDF（Helvetica 文本），用于验证解析器接线。 */
function minimalPdf(text: string): Buffer {
  const escaped = text.replace(/[()\\]/g, match => `\\${match}`);
  const content = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

describe("quote isolated document recognition", () => {
  const pdfInput = () => ({
    fileName: "需求.pdf",
    dataBase64: minimalPdf("Quote requirement: 30 seats, 24 months").toString("base64"),
  });

  it("extracts text from a PDF requirement", async () => {
    const result = await recognizeRequirement(pdfInput());
    expect(result.parserType).toBe("pdf_text");
    expect(result.text).toContain("30 seats");
  }, 20_000);

  it("extracts a normal image using offline OCR in the child", async () => {
    const canvas = createCanvas(1800, 220);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "64px sans-serif";
    context.fillText("QUOTE REQUIREMENT 30 SEATS", 40, 130);
    const result = await recognizeRequirement({ fileName: "requirement.png", dataBase64: canvas.toBuffer("image/png").toString("base64") });
    expect(result.parserType).toBe("image_ocr");
    expect(result.text).toContain("QUOTE REQUIREMENT 30");
  }, 30_000);

  it.each(["xlsx", "xls", "pdf", "docx", "png", "jpg", "webp"])("rejects text disguised as %s", async extension => {
    await expect(recognizeRequirement({ fileName: `disguised.${extension}`, dataBase64: Buffer.from("Seats,Months\n30,24").toString("base64") }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Excel|扩展名/) });
  });

  it("enforces the quote file limit before starting a parser", async () => {
    const parse = vi.spyOn(parser, "parseInChildProcess");
    await expect(recognizeRequirement({ fileName: "oversized.pdf", dataBase64: Buffer.alloc(6 * 1024 * 1024 + 1).toString("base64") }))
      .rejects.toThrow(/6 MB/);
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    ["DOCUMENT_PARSE_TIMEOUT", "TIMEOUT"],
    ["DOCUMENT_PARSE_BUSY", "SERVICE_UNAVAILABLE"],
    ["DOCUMENT_PARSE_FAILED", "SERVICE_UNAVAILABLE"],
  ])("returns a retryable error for %s, cleans up and accepts another attempt", async (failure, code) => {
    const parse = vi.spyOn(parser, "parseInChildProcess").mockRejectedValueOnce(new Error(failure));
    await expect(recognizeRequirement(pdfInput())).rejects.toMatchObject({ code, message: expect.stringContaining("重试") });
    const temporaryFile = parse.mock.calls[0][0];
    expect(fs.existsSync(path.dirname(temporaryFile))).toBe(false);
    await expect(recognizeRequirement(pdfInput())).resolves.toMatchObject({ parserType: "pdf_text" });
  }, 20_000);

  it("passes cancellation and a bounded deadline to the child and removes the cancelled input", async () => {
    const controller = new AbortController();
    const parse = vi.spyOn(parser, "parseInChildProcess").mockImplementationOnce(async (filePath, options) => {
      expect(fs.existsSync(filePath)).toBe(true);
      expect(options).toEqual({ signal: controller.signal, timeoutMs: 60_000 });
      controller.abort();
      throw new Error("DOCUMENT_PARSE_ABORTED");
    });
    await expect(recognizeRequirement(pdfInput(), { signal: controller.signal })).rejects.toMatchObject({ code: "CLIENT_CLOSED_REQUEST" });
    expect(fs.existsSync(path.dirname(parse.mock.calls[0][0]))).toBe(false);
    await expect(recognizeRequirement(pdfInput(), { signal: controller.signal })).rejects.toMatchObject({ code: "CLIENT_CLOSED_REQUEST" });
    expect(parse).toHaveBeenCalledTimes(1);
  });
});
