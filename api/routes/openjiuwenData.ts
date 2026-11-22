/**
 * 中台知识库上传：tRPC batch link 不适合 multipart，单独走 Hono 路由。
 * 管理员 + 功能开关 + 类型/大小白名单；转发到 openJiuwen，不落本地临时文件。
 */
import path from "node:path";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { auditLogs } from "@db/schema";
import { getSessionUserFromRequest } from "../context";
import { env } from "../lib/env";
import { getDb } from "../queries/connection";
import { OpenJiuwenError } from "../integrations/openjiuwen";
import { uploadKnowledgeFile } from "../integrations/openjiuwenData";
import { resolveOpenJiuwenConfig, resolveOpenJiuwenDataLink } from "../services/openjiuwenConfig";
import { hasValidSignature } from "./projectFiles";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SIGNATURE_CHECKED = new Set([".pdf", ".docx", ".pptx", ".xlsx", ".png", ".jpg", ".jpeg"]);
const ALLOWED = new Set([".pdf", ".docx", ".pptx", ".xlsx", ".csv", ".txt", ".md", ".markdown", ".png", ".jpg", ".jpeg"]);

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function errorStatus(error: unknown): ContentfulStatusCode {
  if (error instanceof OpenJiuwenError) {
    if (error.kind === "auth" || error.kind === "config") return 400;
    if (error.status === 404) return 404;
    return 502;
  }
  return 500;
}

export const openjiuwenDataRoutes = new Hono();

openjiuwenDataRoutes.post("/knowledge/upload", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: "请先登录" }, 401);
  if (user.role !== "admin") return c.json({ error: "只有管理员可以上传中台知识库文件" }, 403);
  if (!env.featureOpenjiuwenData) return c.json({ error: "中台数据目录功能当前未启用" }, 412);
  const config = resolveOpenJiuwenConfig();
  const link = resolveOpenJiuwenDataLink();
  if (!config) return c.json({ error: "AI 中台尚未配置" }, 412);
  if (!link.knowledgeBases.length) return c.json({ error: "知识库 id 未配置，先在设置页填写" }, 412);
  const declaredLength = Number(c.req.header("content-length") ?? "");
  // multipart 边界/字段会带来少量开销；提前拒绝明显超限请求，避免先完整读入再报错。
  if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_BYTES + 2 * 1024 * 1024)
    return c.json({ error: "单个文件必须小于等于 10MB" }, 413);
  try {
    const form = await c.req.formData();
    const requestedKnowledgeId = String(form.get("knowledgeId") ?? "").trim();
    const target = requestedKnowledgeId
      ? link.knowledgeBases.find(item => item.id === requestedKnowledgeId)
      : link.knowledgeBases[0];
    if (!target) return c.json({ error: "该知识库不在已挂载列表，请刷新后重试" }, 400);
    const knowledgeId = target.id;
    const file = form.get("file");
    if (!(file instanceof File)) return c.json({ error: "缺少文件" }, 400);
    if (file.size <= 0 || file.size > MAX_FILE_BYTES) return c.json({ error: "单个文件必须小于等于 10MB" }, 413);
    const extension = path.extname(file.name).toLowerCase();
    if (!ALLOWED.has(extension)) return c.json({ error: "不支持的文件类型" }, 415);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (SIGNATURE_CHECKED.has(extension) && !hasValidSignature(extension, bytes))
      return c.json({ error: "文件内容与扩展名不匹配" }, 415);
    const sanitizedBase = file.name.replace(/[\\/:*?"<>|]/g, "_").trim();
    const safeName = Array.from(sanitizedBase).filter(char => char.charCodeAt(0) >= 32).join("").slice(0, 200) || `upload${extension}`;
    const result = await uploadKnowledgeFile(config, {
      knowledgeId,
      workspaceId: config.workspaceId,
      filename: safeName,
      bytes,
      mimeType: MIME_BY_EXT[extension] || "application/octet-stream",
    });
    try {
      getDb().insert(auditLogs).values({
        actorUserId: user.id,
        entityType: "openjiuwen_data",
        entityId: 1,
        action: "knowledge_file_upload",
        afterJson: { fileId: result.fileId, filename: safeName, bytes: file.size, knowledgeId },
      }).run();
    } catch {
      // 审计失败不影响上传结果
    }
    if (!result.fileId) return c.json({ error: "平台未返回 file_id" }, 502);
    return c.json({ fileId: result.fileId });
  } catch (error) {
    if (!(error instanceof OpenJiuwenError)) console.warn("openjiuwen_data_upload_failed", error instanceof Error ? error.name : "unknown");
    return c.json({ error: error instanceof OpenJiuwenError ? error.message : "上传未完成，请稍后重试" }, errorStatus(error));
  }
});
