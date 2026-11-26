import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { sourceDocuments } from "@db/schema";
import { getSessionUserFromRequest } from "../context";
import { env } from "../lib/env";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TOTAL_FILE_BYTES = 200 * 1024 * 1024;
const MIN_FREE_BYTES = 1024 * 1024 * 1024;
const allowed = new Map([
  [".pdf", ["application/pdf"]],
  [
    ".docx",
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/zip",
    ],
  ],
  [
    ".xlsx",
    [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/zip",
    ],
  ],
  [".xls", ["application/vnd.ms-excel", "application/octet-stream"]],
  [".png", ["image/png"]],
  [".jpg", ["image/jpeg"]],
  [".jpeg", ["image/jpeg"]],
  [".webp", ["image/webp"]],
]);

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

projectFiles.post("/upload", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  if (!env.featureProjectMemoryWrite)
    return c.json({ error: "项目记忆写入功能当前未启用" }, 412);
  let finalPath: string | null = null;
  let temporaryPath: string | null = null;
  try {
    const form = await c.req.formData();
    const file = form.get("file");
    const projectId = Number(form.get("projectId"));
    const expectedProjectVersion = Number(form.get("expectedProjectVersion"));
    const title = String(form.get("title") || "").trim();
    const summary = String(form.get("summary") || "").trim() || null;
    const occurredAt = new Date(String(form.get("occurredAt") || ""));
    const replaces = Number(form.get("replacesSourceDocumentId")) || null;
    if (
      !(file instanceof File) ||
      !Number.isInteger(projectId) ||
      !title ||
      Number.isNaN(occurredAt.getTime())
    )
      return c.json({ error: "文件、项目、标题和发生时间为必填项" }, 400);
    if (file.size <= 0 || file.size > MAX_FILE_BYTES)
      return c.json({ error: "单个文件必须小于等于10MB" }, 413);
    const extension = path.extname(file.name).toLowerCase();
    const mimeList = allowed.get(extension);
    if (
      !mimeList ||
      !mimeList.includes(file.type || "application/octet-stream")
    )
      return c.json({ error: "文件格式或MIME类型不受支持" }, 415);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasValidSignature(extension, bytes))
      return c.json({ error: "文件内容与扩展名不匹配" }, 415);
    const access = await requireProjectAccess(
      projectActor(user),
      projectId,
      "edit"
    );
    if (access.project.version !== expectedProjectVersion)
      return c.json({ error: "项目已更新，请刷新后重试" }, 409);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const duplicate = await database()
      .select()
      .from(sourceDocuments)
      .where(
        and(
          eq(sourceDocuments.projectId, projectId),
          eq(sourceDocuments.fileSha256, sha256)
        )
      )
      .limit(1);
    if (duplicate[0]) return c.json({ item: duplicate[0], duplicate: true });
    const usage = await database()
      .select({
        bytes: sql<number>`coalesce(sum(${sourceDocuments.fileSize}),0)`,
      })
      .from(sourceDocuments);
    if ((usage[0]?.bytes ?? 0) + file.size > TOTAL_FILE_BYTES)
      return c.json({ error: "试点文件总额已达到200MB，请改用外部链接" }, 413);
    const root = projectFileRoot();
    const fs = await statfs(path.dirname(root));
    if (fs.bavail * fs.bsize - file.size < MIN_FREE_BYTES)
      return c.json({ error: "服务器可用磁盘低于1GB，已停止上传" }, 507);
    const key = `${projectId}/${randomUUID()}${extension}`;
    finalPath = path.resolve(root, key);
    if (!finalPath.startsWith(root + path.sep))
      throw new Error("无效的存储路径");
    const tempDir = path.join(root, ".tmp");
    await mkdir(tempDir, { recursive: true });
    await mkdir(path.dirname(finalPath), { recursive: true });
    temporaryPath = path.join(tempDir, `${randomUUID()}.upload`);
    await writeFile(temporaryPath, bytes, { flag: "wx" });
    await rename(temporaryPath, finalPath);
    temporaryPath = null;
    const created = database().transaction(tx => {
      const document = tx
        .insert(sourceDocuments)
        .values({
          projectId,
          customerGroupId: access.project.customerGroupId,
          sourceType: "file",
          title,
          summary,
          occurredAt,
          originalFileName: path.basename(file.name),
          mimeType: file.type,
          fileSize: file.size,
          fileSha256: sha256,
          storageKey: key,
          replacesSourceDocumentId: replaces,
          createdBy: user.id,
        })
        .returning()
        .get();
      const memoryRevision = writeMemoryChange(tx, {
        project: access.project,
        actorId: user.id,
        entityType: "source_document",
        entityId: document.id,
        action: "source.file_uploaded",
        eventType: "source",
        title: `上传文件：${document.title}`,
        summary: document.summary,
        occurredAt: document.occurredAt,
        uniqueKey: `source:${document.id}:v0`,
        afterJson: {
          id: document.id,
          fileName: document.originalFileName,
          fileSize: document.fileSize,
          sha256: document.fileSha256,
        },
      });
      return {
        item: document,
        projectVersion: access.project.version + 1,
        memoryRevision,
      };
    });
    finalPath = null;
    return c.json({ ...created, duplicate: false }, 201);
  } catch (error) {
    if (temporaryPath) await unlink(temporaryPath).catch(() => undefined);
    if (finalPath) await unlink(finalPath).catch(() => undefined);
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
