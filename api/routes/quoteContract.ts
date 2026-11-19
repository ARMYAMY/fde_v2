/**
 * 合同初稿文件下载（Word / PDF）。
 * 二进制走独立 HTTP 路由而不是 tRPC：tRPC 只传 JSON，大文件用流式响应更合适。
 * 鉴权与 tRPC 一致：Bearer token；只读接口，但必须对合同所属报价有读权限。
 */
import { Hono } from "hono";
import { documentError, parseDocumentId, withQuoteDownload } from "../services/quoteDownload";
import { getSessionUserFromRequest } from "../context";
import type { ContractActor } from "../services/quoteContractService";
import { getQuoteContract } from "../services/quoteContractService";
import { buildContractDocx } from "../services/quoteContractDocx";
import { buildContractPdf } from "../services/quoteContractPdf";

const FORMATS = new Set(["docx", "pdf"]);

const MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

function safeFilename(customerName: string, contractNo: string, extension: string) {
  const customer = customerName.replace(/[\\/:*?"<>|\r\n]/g, "").slice(0, 40) || "客户";
  return `服务销售合同-${customer}-${contractNo}.${extension}`;
}

function contentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const quoteContractRoutes = new Hono();

quoteContractRoutes.get("/:contractId/:format", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  const contractId = parseDocumentId(c.req.param("contractId"));
  const format = c.req.param("format").toLowerCase();
  if (contractId === null) return c.json({ error: "合同编号不正确" }, 400);
  if (!FORMATS.has(format)) return c.json({ error: "不支持的导出格式" }, 400);

  try {
    const actor: ContractActor = { id: user.id, role: user.role, username: user.username, displayName: user.displayName ?? null };
    const doc = await getQuoteContract(actor, contractId, true);
    const buffer = await withQuoteDownload(user.id, async () => format === "docx" ? buildContractDocx(doc) : await buildContractPdf(doc));
    const filename = safeFilename(doc.customerName, doc.contractNo, format);
    const bytes = buffer.buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new Uint8Array(buffer);
    return c.body(bytes, 200, {
      "Content-Type": MIME[format],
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
