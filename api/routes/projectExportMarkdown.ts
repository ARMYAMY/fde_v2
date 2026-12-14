import { Hono } from "hono";
import { TRPCError } from "@trpc/server";
import { projectExportExecutionSchema } from "../../contracts/projectExport";
import { getSessionUserFromRequest } from "../context";
import { prepareMarkdown } from "../application/project/downloadMarkdown";
import { requireExportInventory } from "../application/project/exportInventory";

export const projectExportMarkdown = new Hono();
projectExportMarkdown.post("/", async c => {
  c.header("Cache-Control", "private, no-store");
  c.header("X-Content-Type-Options", "nosniff");
  const origin = c.req.header("origin");
  if (
    c.req.header("sec-fetch-site") === "cross-site" ||
    (origin && URL.parse(origin)?.host !== new URL(c.req.url).host)
  )
    return c.json({ error: "不允许跨站导出" }, 403);
  if (c.req.header("content-type")?.split(";")[0].trim() !== "application/json")
    return c.json({ error: "请选择有效的导出内容" }, 400);
  const actor = await getSessionUserFromRequest(c.req.raw);
  if (!actor) return c.json({ error: "请重新登录后导出" }, 401);
  const parsed = projectExportExecutionSchema.safeParse(
    await c.req.json().catch(() => null)
  );
  if (!parsed.success || parsed.data.format !== "md")
    return c.json({ error: "请重新选择 Markdown 导出内容" }, 400);
  const input = parsed.data;
  try {
    const file = prepareMarkdown(actor, input);
    const filename = encodeURIComponent(file.name).replace(
      /['()*]/g,
      char => "%" + char.charCodeAt(0).toString(16).toUpperCase()
    );
    const bytes = new TextEncoder().encode(file.content);
    const current = await getSessionUserFromRequest(c.req.raw);
    if (!current || current.id !== actor.id)
      return c.json({ error: "登录已变化，请重新登录" }, 401);
    requireExportInventory(current, input);
    c.header("Content-Type", "text/markdown; charset=utf-8");
    c.header(
      "Content-Disposition",
      "attachment; filename=\"project.md\"; filename*=UTF-8''" + filename
    );
    c.header("Content-Length", String(bytes.byteLength));
    return c.body(bytes);
  } catch (error) {
    if (error instanceof TRPCError) {
      if (error.code === "CONFLICT")
        return c.json(
          { error: "项目内容已变化，请核对刷新后的清单再导出" },
          409
        );
      if (error.code === "NOT_FOUND")
        return c.json({ error: "项目不可用" }, 404);
      if (error.code === "FORBIDDEN")
        return c.json({ error: "没有此项目的导出权限" }, 403);
      if (error.code === "UNAUTHORIZED")
        return c.json({ error: "请重新登录后导出" }, 401);
      if (error.code === "PRECONDITION_FAILED")
        return c.json(
          { error: "所选项目功能当前不可用，请重新确认导出内容" },
          412
        );
      if (error.code === "BAD_REQUEST")
        return c.json({ error: "请重新确认导出内容" }, 400);
    }
    return c.json({ error: "项目资料读取失败，未生成文件，请重试" }, 500);
  }
});
