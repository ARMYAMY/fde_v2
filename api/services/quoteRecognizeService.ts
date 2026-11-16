import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  isInvalidPdfStructure,
  spreadsheetFailure,
} from "@contracts/documentParsing";
import { parseInChildProcess } from "./documentParserProcess";

const MAX_FILE_BYTES = 6 * 1024 * 1024;
const FILE_TOO_LARGE = "文件过大，请控制在 6 MB 以内";

/** 报价需求识别：接受客户文档，复用项目文档解析器提取文本。 */
export const QuoteRecognizeInputSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  dataBase64: z
    .string()
    .min(1)
    .max(4 * Math.ceil(MAX_FILE_BYTES / 3), FILE_TOO_LARGE),
});

const SUPPORTED_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".xlsx",
  ".xls",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".txt",
  ".md",
  ".csv",
]);
const MAX_TEXT = 8000;
const RECOGNITION_TIMEOUT_MS = 60_000;

function recognitionError(error: unknown) {
  if (error instanceof TRPCError) return error;
  const message = error instanceof Error ? error.message : "";
  if (
    message === "DOCUMENT_PARSE_ABORTED" ||
    (error instanceof Error && error.name === "AbortError")
  )
    return new TRPCError({
      code: "CLIENT_CLOSED_REQUEST",
      message: "文档识别已取消，可重新上传识别",
    });
  if (message === "DOCUMENT_PARSE_TIMEOUT")
    return new TRPCError({
      code: "TIMEOUT",
      message: "文档解析超时，请稍后重试，或拆分文件后重新上传",
    });
  if (message === "DOCUMENT_PARSE_BUSY")
    return new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "文档解析服务繁忙，请稍后重试",
    });
  if (
    [
      "DOCUMENT_PARSE_FAILED",
      "DOCUMENT_PARSE_OUTPUT_LIMIT",
      "SPREADSHEET_READ_FAILED",
    ].includes(message)
  )
    return new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "文档解析暂时失败，请稍后重试或改用粘贴文本",
    });
  const spreadsheet = spreadsheetFailure(error);
  if (spreadsheet)
    return new TRPCError({ code: "BAD_REQUEST", message: spreadsheet.message });
  if (message === "DOCUMENT_FILE_TOO_LARGE")
    return new TRPCError({
      code: "PAYLOAD_TOO_LARGE",
      message: FILE_TOO_LARGE,
    });
  if (message === "DOCUMENT_FILE_TYPE_MISMATCH")
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "文件内容与扩展名不一致，请重新导出有效文件后上传",
    });
  if (message === "PDF_PAGE_LIMIT")
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "PDF 超过 50 页，请拆分后上传",
    });
  if (message === "IMAGE_PIXEL_LIMIT")
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "图片或 PDF 页面尺寸过大，请缩小后上传",
    });
  if (isInvalidPdfStructure(error))
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "PDF 文件结构无效，请重新导出有效 PDF 后上传，或改用粘贴文本",
    });
  return new TRPCError({
    code: "BAD_REQUEST",
    message: "未能解析该文件，请确认文件有效后重新上传，或改用粘贴文本",
  });
}

export async function recognizeRequirement(
  input: z.infer<typeof QuoteRecognizeInputSchema>,
  options: { signal?: AbortSignal } = {}
) {
  const { signal } = options;
  const checkAborted = () => {
    if (signal?.aborted)
      throw recognitionError(new Error("DOCUMENT_PARSE_ABORTED"));
  };
  checkAborted();
  const parsed = QuoteRecognizeInputSchema.parse(input);
  const extension = path.extname(parsed.fileName).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "暂不支持该文件类型，请上传 PDF、Word、Excel、图片或纯文本文件",
    });
  }
  const buffer = Buffer.from(parsed.dataBase64, "base64");
  if (buffer.byteLength > MAX_FILE_BYTES)
    throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: FILE_TOO_LARGE });

  if ([".txt", ".md", ".csv"].includes(extension)) {
    const text = buffer.toString("utf8").replace(/\r\n?/g, "\n").trim();
    if (!text)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "文件内容为空，无法识别需求",
      });
    return {
      text: text.slice(0, MAX_TEXT),
      truncated: text.length > MAX_TEXT,
      parserType: "text",
      requiresReview: false,
    };
  }

  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "quote-recognize-")
  );
  const filePath = path.join(directory, `requirement${extension}`);
  try {
    checkAborted();
    await fs.writeFile(filePath, buffer, { mode: 0o600, signal });
    const result = await parseInChildProcess(filePath, {
      signal,
      timeoutMs: RECOGNITION_TIMEOUT_MS,
    });
    checkAborted();
    const text = (result.text ?? "").replace(/\r\n?/g, "\n").trim();
    if (!text)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "未能从文件中识别出文字，请改用粘贴文本",
      });
    return {
      text: text.slice(0, MAX_TEXT),
      truncated: text.length > MAX_TEXT,
      parserType: result.parserType,
      requiresReview: Boolean(result.requiresReview),
    };
  } catch (error) {
    throw recognitionError(error);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
