import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  isInvalidPdfStructure,
  spreadsheetFailure,
} from "@contracts/documentParsing";
import { LlmError } from "../lib/llm";
import { parseInChildProcess } from "./documentParserProcess";
import { transcribeImageWithVision } from "./quoteImageVisionService";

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
  ".pptx",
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
const MAX_TEXT = 12_000;
const RECOGNITION_TIMEOUT_MS = 60_000;
const VISION_TIMEOUT_MS = 120_000;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/** 图片交给多模态模型转写，不再启动本地 OCR；扩展名与实际字节必须一致。 */
function imageMimeFor(buffer: Buffer, extension: string): string | null {
  if (extension === ".png")
    return buffer.length >= 8 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a
      ? "image/png"
      : null;
  if (extension === ".jpg" || extension === ".jpeg")
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
      ? "image/jpeg"
      : null;
  if (extension === ".webp")
    return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP"
      ? "image/webp"
      : null;
  return null;
}

function visionFailure(error: unknown) {
  if (error instanceof TRPCError) return error;
  if (error instanceof LlmError) {
    if (error.kind === "config")
      return new TRPCError({
        code: error.resourceCode === "busy" ? "SERVICE_UNAVAILABLE" : "PRECONDITION_FAILED",
        message: error.resourceCode === "busy"
          ? "AI 服务繁忙，请稍后重试"
          : "AI 视觉识别尚未配置或暂不可用，请管理员检查模型设置",
      });
    if (error.kind === "network")
      return new TRPCError({
        code: error.resourceCode === "cancelled" ? "CLIENT_CLOSED_REQUEST" : "TIMEOUT",
        message: error.resourceCode === "cancelled"
          ? "图片识别已取消，可重新读取"
          : "图片识别超时或网络中断，请重试，或直接把图片内容粘贴到补充说明",
      });
    return new TRPCError({
      code: "BAD_GATEWAY",
      message: "AI 未能识别这张图片，请换一张更清晰的截图，或直接把内容粘贴到补充说明",
    });
  }
  return recognitionError(error);
}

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
  if (message === "DOCUMENT_PPTX_INVALID")
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "PPT 文件结构无效，请重新导出有效 PPT 后上传，或改用粘贴文本",
    });
  if (message === "DOCUMENT_PPTX_TOO_LARGE")
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "PPT 解压后内容过大，请精简图片后重新导出上传",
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
      message: "暂不支持该文件类型，请上传 PDF、Word、PPT、Excel、图片或纯文本文件",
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

  if (IMAGE_EXTENSIONS.has(extension)) {
    const mime = imageMimeFor(buffer, extension);
    if (!mime)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "文件内容与扩展名不一致，请重新导出有效图片后上传",
      });
    try {
      const result = await transcribeImageWithVision({
        dataBase64: parsed.dataBase64,
        mime,
        signal,
        operationTimeoutMs: VISION_TIMEOUT_MS,
      });
      checkAborted();
      const text = result.text.replace(/\r\n?/g, "\n").trim();
      if (!text)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "未能从图片中识别出文字，请换一张更清晰的截图，或直接把内容粘贴到补充说明",
        });
      return {
        text: text.slice(0, MAX_TEXT),
        truncated: text.length > MAX_TEXT,
        parserType: "image_vision",
        requiresReview: result.requiresReview,
      };
    } catch (error) {
      throw visionFailure(error);
    }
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
        message: extension === ".pptx"
          ? "PPT 里没有可提取的文字（可能是图片版），请把关键页截图上传，或粘贴文字说明"
          : "未能从文件中识别出文字，请改用粘贴文本",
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
