/**
 * 中台数据目录路由（管理员）：知识库文件列表/预览/删除、记忆库查询/纠错/删除、沉淀任务。
 * 上传走独立 multipart 路由 api/routes/openjiuwenData.ts；这里只处理 JSON。
 */
import { TRPCError } from "@trpc/server";
import * as XLSX from "xlsx";
import mammoth from "mammoth";
import { auditLogs } from "@db/schema";
import {
  DeleteKnowledgeFileInputSchema,
  DeleteMemoriesInputSchema,
  KnowledgeFileDownloadInputSchema,
  KnowledgeFilePreviewInputSchema,
  KnowledgeFilesInputSchema,
  MemoriesInputSchema,
  MemoryJobsInputSchema,
  RetryMemoryJobInputSchema,
  UpdateMemoryInputSchema,
} from "@contracts/openjiuwenData";
import { getDb } from "../queries/connection";
import { adminQuery, createRouter } from "../middleware";
import { env } from "../lib/env";
import { OpenJiuwenError } from "../integrations/openjiuwen";
import {
  deleteKnowledgeFile,
  deleteMemories,
  getKnowledgeFileContent,
  listKnowledgeBases,
  listKnowledgeFiles,
  listMemories,
  listMemoriesViaBridge,
  listMemoryRepositories,
  updateMemory,
} from "../integrations/openjiuwenData";
import {
  resolveOpenJiuwenConfig,
  resolveOpenJiuwenDataLink,
  resolveOpenJiuwenMemoryBridge,
  OpenJiuwenConfigError,
} from "../services/openjiuwenConfig";
import { listMemoryJobs, retryMemoryJob } from "../services/openjiuwenMemoryJobs";

const PREVIEW_TEXT_TYPES = new Set(["txt", "md", "markdown", "csv", "json", "log"]);
const PREVIEW_SHEET_TYPES = new Set(["xlsx", "xls"]);
const PREVIEW_PDF_PAGES = 5;
const PREVIEW_MAX_CHARS = 20_000;
const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;
const PREVIEW_SHEET_ROWS = 30;
const PREVIEW_SHEET_COLS = 8;

function safe<T>(fn: () => T | Promise<T>) {
  return Promise.resolve()
    .then(fn)
    .catch(error => {
      if (error instanceof TRPCError) throw error;
      if (error instanceof OpenJiuwenConfigError)
        throw new TRPCError({ code: error.status === 409 ? "CONFLICT" : "BAD_REQUEST", message: error.message });
      if (error instanceof OpenJiuwenError) {
        if (error.kind === "auth" || error.kind === "config")
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        if (error.status === 404) throw new TRPCError({ code: "NOT_FOUND", message: error.message });
        if (error.status === 413) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: error.message });
        throw new TRPCError({ code: "BAD_GATEWAY", message: error.message });
      }
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "中台数据操作未完成，请稍后重试" });
    });
}

function requireLink() {
  if (!env.featureOpenjiuwenData)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "中台数据目录功能当前未启用" });
  const config = resolveOpenJiuwenConfig();
  if (!config) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "AI 中台尚未配置，先在设置页填写连接参数" });
  return { config, link: resolveOpenJiuwenDataLink() };
}

/** 多知识库挂载：指定来源必须已挂载；不传=使用第一个。 */
function requireKnowledgeId(requested?: string) {
  const ctx = requireLink();
  const targets = ctx.link.knowledgeBases;
  if (!targets.length)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "知识库 id 未配置，先在设置页填写" });
  const target = requested ? targets.find(item => item.id === requested.trim()) : targets[0];
  if (!target)
    throw new TRPCError({ code: "BAD_REQUEST", message: "该知识库不在已挂载列表，请刷新后重试" });
  return { ...ctx, knowledgeId: target.id, knowledgeLabel: target.label };
}

/** 多记忆库挂载：指定来源必须已挂载；不传=使用第一个。 */
function requireMemoryRepo(requested?: string) {
  const ctx = requireLink();
  const targets = ctx.link.memoryRepositories;
  if (!targets.length)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "记忆库 id 未配置，先在设置页填写" });
  const target = requested ? targets.find(item => item.id === requested.trim()) : targets[0];
  if (!target)
    throw new TRPCError({ code: "BAD_REQUEST", message: "该记忆库不在已挂载列表，请刷新后重试" });
  return { ...ctx, repoId: target.id, memoryLabel: target.label };
}

function writeAudit(actorUserId: number, action: string, after: Record<string, unknown>) {
  try {
    getDb().insert(auditLogs).values({ actorUserId, entityType: "openjiuwen_data", entityId: 1, action, afterJson: after }).run();
  } catch {
    // 审计写入失败不影响主操作
  }
}

export const openjiuwenDataRouter = createRouter({
  status: adminQuery.query(() =>
    safe(() => {
      const link = resolveOpenJiuwenDataLink();
      const config = resolveOpenJiuwenConfig();
      return {
        enabled: env.featureOpenjiuwenData,
        autoMemoryEnabled: env.featureOpenjiuwenMemoryAuto,
        configured: !!config,
        gateway: config?.gateway ?? null,
        workspaceId: config?.workspaceId ?? null,
        knowledgeId: link.knowledgeId,
        knowledgeBases: link.knowledgeBases,
        memoryRepositoryId: link.memoryRepositoryId,
        memoryRepositories: link.memoryRepositories,
        memoryAgentShortCode: link.memoryAgentShortCode,
      };
    })
  ),

  /** 平台目录：直接从 openJiuwen 读取知识库/记忆库名称与 ID，设置页勾选即可，无需手抄。 */
  availableSources: adminQuery.query(() =>
    safe(async () => {
      const { config } = requireLink();
      const [knowledgeResult, memoryResult] = await Promise.allSettled([
        listKnowledgeBases(config, { workspaceId: config.workspaceId }),
        listMemoryRepositories(config, { workspaceId: config.workspaceId }),
      ]);
      const errorOf = (result: PromiseSettledResult<unknown>) => {
        if (result.status === "fulfilled") return null;
        const reason = result.reason;
        return reason instanceof Error ? reason.message : "平台目录读取失败";
      };
      return {
        knowledgeBases: knowledgeResult.status === "fulfilled"
          ? knowledgeResult.value.map(item => ({ id: item.kbId, label: item.name || item.kbId, description: item.description }))
          : [],
        memoryRepositories: memoryResult.status === "fulfilled"
          ? memoryResult.value.map(item => ({ id: item.repoId, label: item.name || item.repoId, description: item.description }))
          : [],
        knowledgeError: errorOf(knowledgeResult),
        memoryError: errorOf(memoryResult),
      };
    })
  ),

  knowledgeFiles: adminQuery.input(KnowledgeFilesInputSchema).query(({ input }) =>
    safe(async () => {
      const { config, knowledgeId, knowledgeLabel } = requireKnowledgeId(input.knowledgeId);
      const result = await listKnowledgeFiles(config, {
        knowledgeId,
        workspaceId: config.workspaceId,
        offset: input.offset ?? 0,
        limit: input.limit ?? 50,
      });
      return { ...result, knowledgeId, knowledgeLabel };
    })
  ),

  knowledgeFilePreview: adminQuery.input(KnowledgeFilePreviewInputSchema).query(({ input }) =>
    safe(async () => {
      const { config, knowledgeId } = requireKnowledgeId(input.knowledgeId);
      const file = await getKnowledgeFileContent(config, { knowledgeId, workspaceId: config.workspaceId, fileId: input.fileId, maxBytes: PREVIEW_MAX_BYTES });
      const extension = ((input.fileName ?? input.fileId).split(".").pop() ?? "").toLowerCase();
      if (PREVIEW_SHEET_TYPES.has(extension)) {
        try {
          const workbook = XLSX.read(file.bytes, { type: "buffer", sheetRows: PREVIEW_SHEET_ROWS + 1 });
          const sheetName = workbook.SheetNames[0];
          if (!sheetName) return { text: "工作簿中没有工作表。", truncated: false, contentType: file.contentType, bytes: file.bytes.length };
          const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], { header: 1, defval: "", blankrows: false });
          const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
          const shown = rows.slice(0, PREVIEW_SHEET_ROWS).map(row =>
            row.slice(0, PREVIEW_SHEET_COLS).map(cell => String(cell ?? "").replace(/[\t\r\n]+/g, " ")).join("\t")
          );
          const truncated = workbook.SheetNames.length > 1 || rows.length > PREVIEW_SHEET_ROWS || maxCols > PREVIEW_SHEET_COLS;
          return {
            text: `工作表：${sheetName}${truncated ? `（仅展示前 ${PREVIEW_SHEET_ROWS} 行 / ${PREVIEW_SHEET_COLS} 列）` : ""}\n\n${shown.join("\n")}`,
            truncated,
            contentType: file.contentType,
            bytes: file.bytes.length,
          };
        } catch {
          return { text: "无法解析该 Excel 工作表，请到 openJiuwen 知识库查看原文件。", truncated: false, contentType: file.contentType, bytes: file.bytes.length };
        }
      }
      if (extension === "pdf") {
        try {
          const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
          const document = await pdfjs.getDocument({
            data: new Uint8Array(file.bytes),
            useSystemFonts: true,
            isEvalSupported: false,
            disableFontFace: true,
          }).promise;
          try {
            const pageTexts: string[] = [];
            const pages = Math.min(document.numPages, PREVIEW_PDF_PAGES);
            for (let pageNo = 1; pageNo <= pages; pageNo++) {
              const page = await document.getPage(pageNo);
              const content = await page.getTextContent();
              const text = content.items.map(item => ("str" in item && typeof item.str === "string" ? item.str : "")).join(" ").replace(/\s+/g, " ").trim();
              if (text) pageTexts.push(`第 ${pageNo} 页\n${text}`);
            }
            const text = pageTexts.join("\n\n");
            return {
              text: text.slice(0, PREVIEW_MAX_CHARS) || "（PDF 没有可提取的文字，可能是扫描件）",
              truncated: document.numPages > pages || text.length > PREVIEW_MAX_CHARS,
              contentType: file.contentType,
              bytes: file.bytes.length,
            };
          } finally {
            await document.destroy();
          }
        } catch {
          return { text: "无法解析该 PDF，请到 openJiuwen 知识库查看原文件。", truncated: false, contentType: file.contentType, bytes: file.bytes.length };
        }
      }
      if (extension === "docx") {
        try {
          const result = await mammoth.extractRawText({ buffer: file.bytes });
          const text = result.value.replace(/\n{3,}/g, "\n\n").trim();
          return {
            text: text.slice(0, PREVIEW_MAX_CHARS) || "（文档没有可提取的文字内容）",
            truncated: text.length > PREVIEW_MAX_CHARS,
            contentType: file.contentType,
            bytes: file.bytes.length,
          };
        } catch {
          return { text: "无法解析该 Word 文档，请到 openJiuwen 知识库查看原文件。", truncated: false, contentType: file.contentType, bytes: file.bytes.length };
        }
      }
      const isText = PREVIEW_TEXT_TYPES.has(extension) || file.contentType.startsWith("text/");
      if (!isText) return { text: null, truncated: false, contentType: file.contentType, bytes: file.bytes.length };
      const raw = file.bytes.toString("utf8");
      return {
        text: raw.slice(0, PREVIEW_MAX_CHARS),
        truncated: raw.length > PREVIEW_MAX_CHARS,
        contentType: file.contentType,
        bytes: file.bytes.length,
      };
    })
  ),

  knowledgeFileDownload: adminQuery.input(KnowledgeFileDownloadInputSchema).query(({ input }) =>
    safe(async () => {
      const { config, knowledgeId } = requireKnowledgeId(input.knowledgeId);
      const file = await getKnowledgeFileContent(config, { knowledgeId, workspaceId: config.workspaceId, fileId: input.fileId, maxBytes: DOWNLOAD_MAX_BYTES });
      if (file.bytes.length > DOWNLOAD_MAX_BYTES)
        throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "文件超过 25MB，请到 openJiuwen 知识库下载" });
      return {
        fileName: input.fileName?.trim() || input.fileId,
        contentType: file.contentType,
        base64: file.bytes.toString("base64"),
      };
    })
  ),

  deleteKnowledgeFile: adminQuery.input(DeleteKnowledgeFileInputSchema).mutation(({ input, ctx }) =>
    safe(async () => {
      const { config, knowledgeId } = requireKnowledgeId(input.knowledgeId);
      await deleteKnowledgeFile(config, { knowledgeId, workspaceId: config.workspaceId, fileId: input.fileId });
      writeAudit(ctx.user.id, "knowledge_file_delete", { fileId: input.fileId, knowledgeId });
      return { ok: true };
    })
  ),

  memories: adminQuery.input(MemoriesInputSchema).query(({ input }) =>
    safe(async () => {
      const { config, repoId, memoryLabel } = requireMemoryRepo(input.repoId);
      const bridge = resolveOpenJiuwenMemoryBridge();
      if (bridge) {
        const bridged = await listMemoriesViaBridge({
          baseUrl: bridge.url,
          token: bridge.token,
          repoId,
          pageNum: input.pageNum ?? 1,
          pageSize: input.pageSize ?? 20,
          memoryType: input.memoryType,
        });
        return { ...bridged, repoId, memoryLabel, via: "bridge" as const };
      }
      const result = await listMemories(config, {
        repoId,
        workspaceId: config.workspaceId,
        pageNum: input.pageNum ?? 1,
        pageSize: input.pageSize ?? 20,
        memoryType: input.memoryType,
      });
      return { ...result, repoId, memoryLabel, via: "platform" as const };
    })
  ),

  updateMemory: adminQuery.input(UpdateMemoryInputSchema).mutation(({ input, ctx }) =>
    safe(async () => {
      const { config, repoId } = requireMemoryRepo(input.repoId);
      if (resolveOpenJiuwenMemoryBridge())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前记忆列表来自只读桥接，不支持纠错；请到 openJiuwen 平台操作" });
      await updateMemory(config, {
        repoId,
        workspaceId: config.workspaceId,
        memoryId: input.memoryId,
        content: input.content,
        type: input.type,
      });
      writeAudit(ctx.user.id, "memory_update", { memoryId: input.memoryId, contentLength: input.content.length });
      return { ok: true };
    })
  ),

  deleteMemories: adminQuery.input(DeleteMemoriesInputSchema).mutation(({ input, ctx }) =>
    safe(async () => {
      const { config, repoId } = requireMemoryRepo(input.repoId);
      if (resolveOpenJiuwenMemoryBridge())
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "当前记忆列表来自只读桥接，不支持删除；请到 openJiuwen 平台操作" });
      await deleteMemories(config, { repoId, workspaceId: config.workspaceId, memoryIds: input.memoryIds });
      writeAudit(ctx.user.id, "memory_delete", { count: input.memoryIds.length, repoId });
      return { ok: true };
    })
  ),

  memoryJobs: adminQuery.input(MemoryJobsInputSchema).query(({ input }) =>
    safe(() => ({
      enabled: env.featureOpenjiuwenMemoryAuto,
      jobs: listMemoryJobs(input.limit ?? 10),
    }))
  ),

  retryMemoryJob: adminQuery.input(RetryMemoryJobInputSchema).mutation(({ input, ctx }) =>
    safe(() => {
      const retried = retryMemoryJob(input.jobId);
      writeAudit(ctx.user.id, "memory_job_retry", { jobId: input.jobId, retried });
      return { ok: retried };
    })
  ),
});
