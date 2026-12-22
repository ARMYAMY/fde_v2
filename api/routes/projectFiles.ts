import { readLibraryOperation } from "../application/project/libraryUploadOperation";
import { saveLibraryUpload } from "../application/project/libraryUpload";
import { downloadLibraryOriginal } from "../application/project/libraryDownload";
import { projectFileRoot } from "../core/project/projectFileRoot";
import { Hono } from "hono";
import { getSessionUserFromRequest } from "../context";
import { env } from "../lib/env";
import { projectActor } from "../services/projectMemoryAccess";

export { projectFileRoot };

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

// A tab may outlive its session. This optional precondition never supplies the actor.
function uploadActorChanged(request: Request, actorId: number) {
  const expected = request.headers.get("X-Upload-Actor");
  return expected !== null && expected !== String(actorId);
}

export const projectFiles = new Hono();

projectFiles.get("/uploads/:operationId", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  if (uploadActorChanged(c.req.raw, user.id))
    return c.json({ error: "登录账号已变化，请切回原账号" }, 403);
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
  if (uploadActorChanged(c.req.raw, user.id))
    return c.json({ error: "登录账号已变化，请切回原账号" }, 403);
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
    const { bytes, name, mimeType, sha256 } = await downloadLibraryOriginal(
      id,
      projectFileRoot(),
      async () => {
        const current = await getSessionUserFromRequest(c.req.raw);
        return current ? projectActor(current) : null;
      }
    );
    // Preserve the original name while preventing paths and header control bytes.
    const filename = [...name]
      .map(char =>
        char === "/" || char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
          ? "_"
          : char
      )
      .join("");
    const encodedName = encodeURIComponent(filename).replace(
      /[!'()*]/g,
      char => "%" + char.charCodeAt(0).toString(16).toUpperCase()
    );
    return new Response(bytes, {
      headers: {
        "content-type": mimeType || "application/octet-stream",
        "content-length": String(bytes.length),
        "x-file-size": String(bytes.length),
        "x-file-sha256": sha256,
        "content-security-policy": "sandbox",
        "content-disposition": `attachment; filename*=UTF-8''${encodedName}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (
      !["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "BAD_REQUEST"].includes(code ?? "")
    )
      return c.json({ error: "原文件读取失败，请重试或联系项目负责人" }, 500);
    const safe = safeError(error);
    return c.json({ error: safe.message }, safe.status as 400);
  }
});
