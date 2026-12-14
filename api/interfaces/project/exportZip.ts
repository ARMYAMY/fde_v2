import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { TRPCError } from "@trpc/server";
import { projectExportExecutionSchema } from "../../../contracts/projectExport";
import { getSessionUserFromRequest } from "../../context";
import { projectActor } from "../../services/projectMemoryAccess";
import { exportProjectZip } from "../../application/project/exportZip";

export const projectZipRoutes = new Hono();
const statuses = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  PRECONDITION_FAILED: 507,
} as const;

projectZipRoutes.post("/zip", bodyLimit({ maxSize: 16 * 1024 }), async c => {
  const request = c.req.raw;
  const origin = request.headers.get("origin");
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      (origin && URL.parse(origin)?.host !== new URL(request.url).host))
    return c.json({ error: "不允许跨站导出" }, 403);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    return c.json({ error: "请选择有效的导出内容" }, 400);
  async function session() {
    const user = await getSessionUserFromRequest(request);
    return user ? projectActor(user) : null;
  }
  const actor = await session();
  if (!actor) return c.json({ error: "请先登录" }, 401);
  const parsed = projectExportExecutionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || parsed.data.format !== "zip")
    return c.json({ error: "请选择有效的 ZIP 导出内容" }, 400);
  try {
    const result = await exportProjectZip(parsed.data, actor, session, request.signal);
    const encoded = encodeURIComponent(result.name.replace(/[\ud800-\udfff]/gu, "_")).replace(/['()*!]/g, ch => "%" + ch.charCodeAt(0).toString(16));
    return new Response(result.stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": "attachment; filename*=UTF-8''" + encoded,
        "Content-Length": String(result.size),
        "X-File-Size": String(result.size),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (error) {
    if (error instanceof TRPCError && Object.hasOwn(statuses, error.code))
      return c.json({ error: error.message }, statuses[error.code as keyof typeof statuses]);
    return c.json({ error: "资料包生成失败，请检查原件与图片是否缺失或损坏后重试" }, 500);
  }
});
