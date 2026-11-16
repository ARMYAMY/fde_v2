/**
 * 客户确认单文件下载（Word / PDF）。
 * 二进制走独立 HTTP 路由而不是 tRPC：tRPC 只传 JSON，大文件用流式响应更合适。
 * 鉴权与 tRPC 一致：Bearer token；只读接口，任何已登录账号都可下载。
 */
import { Hono } from "hono";
import type { ConfirmationDocumentFormat } from "@contracts/quoteConfirmation";
import { getSessionUserFromRequest } from "../context";
import { buildConfirmationDocx } from "../services/quoteConfirmationDocx";
import { buildConfirmationPdf } from "../services/quoteConfirmationPdf";
import { loadQuoteConfirmation, publishedDocument } from "../services/quoteConfirmationService";
import { MAIL_ATTACHMENT_META } from "../services/quoteConfirmationMail";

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
  const quoteId = Number.parseInt(c.req.param("quoteId"), 10);
  const format = c.req.param("format").toLowerCase();
  if (!Number.isFinite(quoteId) || quoteId <= 0) return c.json({ error: "报价编号不正确" }, 400);
  if (!FORMATS.has(format)) return c.json({ error: "不支持的导出格式" }, 400);

  try {
    const doc = publishedDocument(await loadQuoteConfirmation(quoteId));
    const typedFormat = format as ConfirmationDocumentFormat;
    const buffer = typedFormat === "docx" ? buildConfirmationDocx(doc) : await buildConfirmationPdf(doc);
    const filename = safeFilename(doc.customerName, doc.quoteNo, doc.summary.revisionNo, MAIL_ATTACHMENT_META[typedFormat].extension);
    const bytes = new Uint8Array(buffer.length);
    bytes.set(buffer);
    return c.body(bytes, 200, {
      "Content-Type": MAIL_ATTACHMENT_META[typedFormat].mime,
      "Content-Length": String(buffer.length),
      "Content-Disposition": contentDisposition(filename),
      "Cache-Control": "no-store",
    });
  } catch (error) {
    return c.json({ error: `生成确认单失败：${(error as Error).message}` }, 500);
  }
});
