/**
 * 报价单文件下载（PDF）。
 *
 * 与合同/确认单下载同一路线：二进制走独立 HTTP 路由而不是 tRPC，Bearer 鉴权。
 * 权限与详情页导出按钮一致：仅报价负责人/管理员，且当前修订必须通过导出闸门
 * （成本补齐、折扣审批/红线）。软删报价默认不可导出。
 */
import { Hono } from "hono";
import { TRPCError } from "@trpc/server";
import { QuotePresentationSchema } from "@contracts/quote";
import { getSessionUserFromRequest } from "../context";
import { documentError, parseDocumentId, withQuoteDownload } from "../services/quoteDownload";
import { getQuoteDetail } from "../services/quoteService";
import { buildQuotePdf } from "../services/quotePdf";
import { getCompanyProfile } from "../services/companyProfile";

const FORMATS = new Set(["pdf"]);

const MIME: Record<string, string> = {
  pdf: "application/pdf",
};

function contentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** 报价版本号从 v0 开始，允许 0；只有负数/非法字符才拒绝。 */
function revisionNumber(value: string | undefined): number | null | undefined {
  if (value == null || value === "") return undefined;
  if (!/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export const quoteDocumentRoutes = new Hono();

quoteDocumentRoutes.get("/:quoteId/:format", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  const quoteId = parseDocumentId(c.req.param("quoteId"));
  const format = c.req.param("format").toLowerCase();
  if (quoteId === null) return c.json({ error: "报价编号不正确" }, 400);
  if (!FORMATS.has(format)) return c.json({ error: "不支持的导出格式" }, 400);

  const revisionNo = revisionNumber(c.req.query("revisionNo"));
  if (revisionNo === null) return c.json({ error: "报价版本不正确" }, 400);
  const mode = c.req.query("mode") === "man_day" ? "man_day" : "value_pack";

  try {
    const detail = await getQuoteDetail(quoteId, {
      currentOnly: true,
      ...(revisionNo != null ? { revisionNo } : {}),
    });
    const quote = detail.quote;
    if (user.role !== "admin" && quote.ownerUserId !== user.id) {
      throw new TRPCError({ code: "FORBIDDEN", message: "仅报价负责人或管理员可对外导出" });
    }
    const revision = detail.currentRevision;
    if (!revision) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该报价版本不存在，请刷新后重试" });
    const gate = revision.approvalGate;
    if (!gate.canExport) {
      const reason = gate.costUnknown
        ? "成本待补全，本修订不能导出"
        : `${gate.reasons.includes("below_redline") ? "真实毛利已跌破红线；" : ""}${gate.reasons.includes("discount") ? "折扣超过审批阈值；" : ""}本修订尚未获批准`;
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: reason });
    }

    const parsedPresentation = QuotePresentationSchema.safeParse(quote.presentationJson);
    const presentation = parsedPresentation.success ? parsedPresentation.data : null;
    const company = getCompanyProfile();
    const buffer = await withQuoteDownload(user.id, () => buildQuotePdf({
      quote,
      revisionNo: revision.revisionNo,
      priceBookVersion: revision.priceBookVersion,
      breakdown: revision.breakdownJson,
      presentation,
      mode,
      company,
    }));
    const filename = `${quote.quoteNo}-报价单.pdf`;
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
