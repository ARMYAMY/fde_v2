/**
 * 客户确认单文件下载（Word / PDF）。
 * 二进制走独立 HTTP 路由而不是 tRPC：tRPC 只传 JSON，大文件用流式响应更合适。
 * 鉴权与 tRPC 一致：Bearer token；只读接口，但必须对报价有读权限。
 */
import { Hono } from "hono";
import { documentError, parseDocumentId, withQuoteDownload } from "../services/quoteDownload";
import type { ConfirmationDocumentFormat } from "@contracts/quoteConfirmation";
import { getSessionUserFromRequest } from "../context";
import { buildConfirmationDocx } from "../services/quoteConfirmationDocx";
import { buildConfirmationPdf } from "../services/quoteConfirmationPdf";
import { loadQuoteConfirmation, publishedDocument } from "../services/quoteConfirmationService";
import { assertConfirmationExportable } from "../services/quoteConfirmationGate";
import { MAIL_ATTACHMENT_META } from "../services/quoteConfirmationMail";
import { assertQuoteReadable } from "../services/quoteAccess";

const FORMATS = new Set(["docx", "pdf"]);

function safeFilename(customerName: string, quoteNo: string, revisionNo: number, extension: string) {
  const customer = customerName.replace(/[\\/:*?"<>|\r\n]/g, "").slice(0, 40) || "客户";
  return `客户需求与报价确认单-${customer}-${quoteNo}-v${revisionNo}.${extension}`;
}

function contentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const quoteConfirmationRoutes = new Hono();

quoteConfirmationRoutes.get("/:quoteId/:format", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  const quoteId = parseDocumentId(c.req.param("quoteId"));
  const format = c.req.param("format").toLowerCase();
  if (quoteId === null) return c.json({ error: "报价编号不正确" }, 400);
  if (!FORMATS.has(format)) return c.json({ error: "不支持的导出格式" }, 400);

  try {
    await assertQuoteReadable(user, quoteId);
    const loaded = await loadQuoteConfirmation(quoteId);
    assertConfirmationExportable(loaded);
    const doc = publishedDocument(loaded);
    const typedFormat = format as ConfirmationDocumentFormat;
    const buffer = await withQuoteDownload(user.id, async () => typedFormat === "docx" ? buildConfirmationDocx(doc) : await buildConfirmationPdf(doc));
    const filename = safeFilename(doc.customerName, doc.quoteNo, doc.summary.revisionNo, MAIL_ATTACHMENT_META[typedFormat].extension);
    const bytes = buffer.buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new Uint8Array(buffer);
    return c.body(bytes, 200, {
      "Content-Type": MAIL_ATTACHMENT_META[typedFormat].mime,
      "Content-Length": String(buffer.length),
      "Content-Disposition": contentDisposition(filename),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
  } catch (error) {
    const failure = documentError(error);
    return c.json({ error: failure.message }, failure.status);
  }
});
