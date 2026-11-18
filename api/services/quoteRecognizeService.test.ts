import fs from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LlmError } from "../lib/llm";
import { createZip } from "../lib/minizip";
import { recognizeRequirement } from "./quoteRecognizeService";
import * as parser from "./documentParserProcess";
import { buildParserWorker } from "../../tests/support/excelWorkbook";

const vision = vi.hoisted(() => ({ transcribeImageWithVision: vi.fn() }));
vi.mock("./quoteImageVisionService", () => ({ transcribeImageWithVision: vision.transcribeImageWithVision }));

const testRoot = path.resolve(import.meta.dirname, "../../.local/test-runs");
fs.mkdirSync(testRoot, { recursive: true });
const directory = fs.mkdtempSync(path.join(testRoot, "quote-recognize-"));
beforeAll(async () => {
  vi.stubEnv("PROJECT_DOCUMENT_PARSER_PATH", await buildParserWorker(directory));
}, 30_000);
beforeEach(() => { vision.transcribeImageWithVision.mockReset(); });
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

/** 最小 PPTX：presentation.xml + rels 决定放映顺序，文本在 slideN.xml 的 a:t 中。 */
function minimalPptx(slides: string[]): Buffer {
  const slideXml = (text: string) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree><p:sp><p:txBody>` +
    text.split("\n").map(line => `<a:p><a:r><a:t>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a:t></a:r></a:p>`).join("") +
    `</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const presentation =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldIdLst>` +
    `</p:presentation>`;
  const rels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    slides.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join("") +
    `</Relationships>`;
  return createZip([
    { name: "ppt/presentation.xml", data: presentation },
    { name: "ppt/_rels/presentation.xml.rels", data: rels },
    ...slides.map((text, index) => ({ name: `ppt/slides/slide${index + 1}.xml`, data: slideXml(text) })),
  ]);
}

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

  it("extracts PPTX slide text in presentation order", async () => {
    const result = await recognizeRequirement({
      fileName: "客户需求.pptx",
      dataBase64: minimalPptx([
        "封面：知识库问答系统",
        "一期交付：导入现有文档 & 权限控制\n二期：企业微信接入",
        "交付要求：部署在客户服务器，含一次培训",
      ]).toString("base64"),
    });
    expect(result.parserType).toBe("pptx");
    expect(result.text).toContain("一期交付：导入现有文档 & 权限控制");
    expect(result.text).toContain("二期：企业微信接入");
    expect(result.text).toContain("交付要求：部署在客户服务器");
    expect(result.text.indexOf("封面")).toBeLessThan(result.text.indexOf("一期交付"));
    expect(result.text.indexOf("一期交付")).toBeLessThan(result.text.indexOf("交付要求"));
  }, 20_000);

  it("rejects a ZIP that is not a PowerPoint deck", async () => {
    await expect(recognizeRequirement({
      fileName: "伪装.pptx",
      dataBase64: createZip([{ name: "word/document.xml", data: "<w:document/>" }]).toString("base64"),
    })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/扩展名|PPT/) });
  });

  it("extracts a normal image with the vision model instead of local OCR", async () => {
    const canvas = createCanvas(300, 120);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "36px sans-serif";
    context.fillText("QUOTE REQUIREMENT 30 SEATS", 20, 70);
    vision.transcribeImageWithVision.mockResolvedValueOnce({ text: "QUOTE REQUIREMENT 30 SEATS", requiresReview: false });
    const parse = vi.spyOn(parser, "parseInChildProcess");
    const result = await recognizeRequirement({ fileName: "requirement.png", dataBase64: canvas.toBuffer("image/png").toString("base64") });
    expect(result.parserType).toBe("image_vision");
    expect(result.text).toContain("QUOTE REQUIREMENT 30");
    expect(parse).not.toHaveBeenCalled();
    expect(vision.transcribeImageWithVision).toHaveBeenCalledWith(expect.objectContaining({
      mime: "image/png",
      dataBase64: expect.any(String),
    }));
  }, 30_000);

  it("maps vision timeouts to a retryable image error", async () => {
    vision.transcribeImageWithVision.mockRejectedValueOnce(new LlmError("upstream timeout", "network", "timeout"));
    const canvas = createCanvas(80, 80);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await expect(recognizeRequirement({ fileName: "requirement.jpg", dataBase64: canvas.toBuffer("image/jpeg").toString("base64") }))
      .rejects.toMatchObject({ code: "TIMEOUT", message: expect.stringContaining("超时") });
  });

  it.each(["xlsx", "xls", "pdf", "docx", "pptx", "png", "jpg", "webp"])("rejects text disguised as %s", async extension => {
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
