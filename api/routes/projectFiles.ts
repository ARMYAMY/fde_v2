import { readLibraryOperation } from "../application/project/libraryUploadOperation";
import { saveLibraryUpload } from "../application/project/libraryUpload";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { sourceDocuments } from "@db/schema";
import { getSessionUserFromRequest } from "../context";
import { env } from "../lib/env";
import {
  database,
  projectActor,
  requireProjectAccess,
} from "../services/projectMemoryAccess";

export function projectFileRoot() {
  return path.resolve(
    env.projectFileRoot ||
      (env.isProduction
        ? "/root/fde-app-dev/project-files"
        : path.join(process.cwd(), "project-files"))
  );
}

export function hasValidSignature(extension: string, bytes: Uint8Array) {
  const starts = (...values: number[]) =>
    values.every((value, index) => bytes[index] === value);
  if (extension === ".pdf") return starts(0x25, 0x50, 0x44, 0x46);
  if ([".docx", ".xlsx", ".pptx"].includes(extension))
    return starts(0x50, 0x4b, 0x03, 0x04);
  if (extension === ".xls") return starts(0xd0, 0xcf, 0x11, 0xe0);
  if (extension === ".png") return starts(0x89, 0x50, 0x4e, 0x47);
  if ([".jpg", ".jpeg"].includes(extension)) return starts(0xff, 0xd8, 0xff);
  if (extension === ".webp")
    return (
      starts(0x52, 0x49, 0x46, 0x46) &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    );
  return false;
}

function safeError(error: unknown) {
  const value = error as { code?: string; message?: string };
  const status =
    value.code === "UNAUTHORIZED"
      ? 401
      : value.code === "FORBIDDEN"
        ? 403
        : value.code === "NOT_FOUND"
          ? 404
          : value.code === "CONFLICT"
            ? 409
            : 400;
  return { status, message: value.message || "文件操作失败" };
}

export const projectFiles = new Hono();

projectFiles.get("/uploads/:operationId", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  if (!env.featureProjectMemoryWrite) return c.json({ error: "项目记忆写入功能当前未启用" }, 412);
  const id = c.req.param("operationId").toLowerCase();
  const projectId = Number(c.req.query("projectId"));
  if (!Number.isSafeInteger(projectId) || projectId <= 0 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    return c.json({ error: "查询参数无效" }, 400);
  try { return c.json({ operation: await readLibraryOperation(projectActor(user), projectId, id, projectFileRoot()) }); }
  catch (error) {
    if (!["FORBIDDEN", "NOT_FOUND", "CONFLICT", "BAD_REQUEST", "UNAUTHORIZED"].includes((error as {code?:string}).code ?? ""))
      return c.json({ error: "无法核对原文件，请稍后重试" }, 500);
    const safe = safeError(error); return c.json({ error: safe.message }, safe.status as 400);
  }
});

projectFiles.post("/upload", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  if (!env.featureProjectMemoryWrite)
    return c.json({ error: "项目记忆写入功能当前未启用" }, 412);
  try {
    const result = await saveLibraryUpload(
      projectActor(user),
      await c.req.formData(),
      projectFileRoot()
    );
    return c.json(result, result.duplicate ? 200 : 201);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "PAYLOAD_TOO_LARGE")
      return c.json({ error: (error as Error).message }, 413);
    if (code === "UNSUPPORTED_MEDIA_TYPE")
      return c.json({ error: (error as Error).message }, 415);
    if (code === "PRECONDITION_FAILED")
      return c.json({ error: (error as Error).message }, 507);
    if (
      ![
        "FORBIDDEN",
        "NOT_FOUND",
        "CONFLICT",
        "BAD_REQUEST",
        "UNAUTHORIZED",
      ].includes(code ?? "")
    )
      return c.json({ error: "文件保存失败" }, 500);
    const safe = safeError(error);
    return c.json({ error: safe.message }, safe.status as 400);
  }
});

projectFiles.get("/:sourceDocumentId/download", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  try {
    const id = Number(c.req.param("sourceDocumentId"));
    const rows = await database()
      .select()
      .from(sourceDocuments)
      .where(eq(sourceDocuments.id, id))
      .limit(1);
    const item = rows[0];
    if (!item || !item.storageKey || item.archivedAt)
      return c.json({ error: "文件不存在" }, 404);
    const access = await requireProjectAccess(
      projectActor(user),
      item.projectId,
      "read"
    );
    if (!access.canReadRaw)
      return c.json({ error: "只有项目成员和管理员可以下载原文件" }, 403);
    const root = projectFileRoot();
    const fullPath = path.resolve(root, item.storageKey);
    if (!fullPath.startsWith(root + path.sep))
      return c.json({ error: "无效的文件路径" }, 400);
    const bytes = await readFile(fullPath);
    const name = encodeURIComponent(item.originalFileName || "download");
    return new Response(bytes, {
      headers: {
        "content-type": item.mimeType || "application/octet-stream",
        "content-length": String(bytes.length),
        "content-disposition": `attachment; filename*=UTF-8''${name}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    const safe = safeError(error);
    return c.json({ error: safe.message }, safe.status as 400);
  }
});
