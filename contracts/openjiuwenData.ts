/** 中台数据目录（知识库 + 记忆库）的输入契约；输出类型在路由内联推导。 */
import { z } from "zod";

export const KnowledgeFilesInputSchema = z.object({
  /** 不传=使用第一个已挂载知识库。 */
  knowledgeId: z.string().trim().max(200).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type KnowledgeFilesInput = z.infer<typeof KnowledgeFilesInputSchema>;

export const KnowledgeFilePreviewInputSchema = z.object({
  fileId: z.string().trim().min(1).max(200),
  /** 列表里带回的文件名，用于判断是否文本类型（fileId 不含扩展名）。 */
  fileName: z.string().trim().max(300).optional(),
  /** 多知识库挂载时指定来源；不传=使用第一个。 */
  knowledgeId: z.string().trim().max(200).optional(),
});

export const KnowledgeFileDownloadInputSchema = z.object({
  fileId: z.string().trim().min(1).max(200),
  fileName: z.string().trim().max(300).optional(),
  knowledgeId: z.string().trim().max(200).optional(),
});
export type KnowledgeFilePreviewInput = z.infer<typeof KnowledgeFilePreviewInputSchema>;

export const DeleteKnowledgeFileInputSchema = z.object({
  fileId: z.string().trim().min(1).max(200),
  knowledgeId: z.string().trim().max(200).optional(),
});
export type DeleteKnowledgeFileInput = z.infer<typeof DeleteKnowledgeFileInputSchema>;

export const MemoriesInputSchema = z.object({
  /** 不传=使用第一个已挂载记忆库。 */
  repoId: z.string().trim().max(200).optional(),
  pageNum: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
  memoryType: z.string().trim().max(50).optional(),
});
export type MemoriesInput = z.infer<typeof MemoriesInputSchema>;

export const UpdateMemoryInputSchema = z.object({
  memoryId: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1, "记忆内容不能为空").max(5000, "记忆内容最多 5000 字"),
  type: z.string().trim().max(50).optional(),
  /** 多记忆库挂载时指定来源；不传=使用第一个。 */
  repoId: z.string().trim().max(200).optional(),
});
export type UpdateMemoryInput = z.infer<typeof UpdateMemoryInputSchema>;

export const DeleteMemoriesInputSchema = z.object({
  memoryIds: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  repoId: z.string().trim().max(200).optional(),
});
export type DeleteMemoriesInput = z.infer<typeof DeleteMemoriesInputSchema>;

export const MemoryJobsInputSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});
export type MemoryJobsInput = z.infer<typeof MemoryJobsInputSchema>;

export const RetryMemoryJobInputSchema = z.object({
  jobId: z.number().int().positive(),
});
export type RetryMemoryJobInput = z.infer<typeof RetryMemoryJobInputSchema>;
