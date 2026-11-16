/**
 * 合同初稿文件下载（Word / PDF）。
 * 二进制走独立 HTTP 路由而不是 tRPC：tRPC 只传 JSON，大文件用流式响应更合适。
 * 鉴权与 tRPC 一致：Bearer token；只读接口，任何已登录账号都可下载。
 */
import { Hono } from "hono";
import { getSessionUserFromRequest } from "../context";
import type { ContractActor } from "../services/quoteContractService";
import { getQuoteContract, contractRowOf } from "../services/quoteContractService";
import { buildContractDocx } from "../services/quoteContractDocx";
import { buildContractPdf } from "../services/quoteContractPdf";

const FORMATS = new Set(["docx", "pdf"]);

const MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

function safeFilename(customerName: string, contractNo: string, extension: string) {
  const customer = customerName.replace(/[\\/:*?"<>|\r\n]/g, "").slice(0, 40) || "客户";
  return `技术开发与服务合同初稿-${customer}-${contractNo}.${extension}`;
}

function contentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const quoteContractRoutes = new Hono();

quoteContractRoutes.get("/:contractId/:format", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  const contractId = Number.parseInt(c.req.param("contractId"), 10);
  const format = c.req.param("format").toLowerCase();
  if (!Number.isFinite(contractId) || contractId <= 0) return c.json({ error: "合同编号不正确" }, 400);
  if (!FORMATS.has(format)) return c.json({ error: "不支持的导出格式" }, 400);
  const row = contractRowOf(contractId);
  if (!row) return c.json({ error: "合同不存在" }, 404);

  try {
    const actor: ContractActor = { id: user.id, role: user.role, displayName: user.displayName ?? null };
    const doc = await getQuoteContract(actor, contractId);
    const buffer = format === "docx" ? buildContractDocx(doc) : await buildContractPdf(doc);
    const filename = safeFilename(doc.customerName, doc.contractNo, format);
    const bytes = new Uint8Array(buffer.length);
    bytes.set(buffer);
    return c.body(bytes, 200, {
      "Content-Type": MIME[format],
      "Content-Length": String(buffer.length),
      "Content-Disposition": contentDisposition(filename),
      "Cache-Control": "no-store",
    });
  } catch (error) {
    return c.json({ error: `生成合同失败：${(error as Error).message}` }, 500);
  }
});
