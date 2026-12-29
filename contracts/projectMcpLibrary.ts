import { z } from "zod";
import { libraryExtensions, libraryStages } from "./libraryUpload";

const projectId = z.int().positive().describe("list_projects 返回的项目 ID");
const file = {
  projectId,
  sourceDocumentId: z.int().positive().describe("list_project_files 返回的资料 ID，同名资料按 ID 区分"),
};

export const listProjectFilesInput = z.strictObject({
  projectId,
  search: z.string().trim().min(1).max(200).optional().describe("展示名称包含的文字，按字面匹配"),
  format: z.enum(libraryExtensions).optional().describe("小写扩展名，不带点"),
  stage: z.enum(libraryStages).optional().describe("所属阶段，未分类资料归入其他"),
  limit: z.int().min(1).max(50).default(20),
  cursor: z.int().positive().optional().describe("原样传入上一页的 nextCursor，保持筛选条件不变"),
});

export const getProjectFileInput = z.strictObject(file);

export const readProjectFileInput = z.strictObject({
  ...file,
  offset: z.int().nonnegative().default(0).describe("首段从 0 开始，续读传上一段的 nextOffset"),
  limit: z.int().min(1).max(16000).default(4000).describe("UTF-16 单元数，代理对保持完整"),
  locatorOffset: z.int().positive().optional().describe("仅续取定位时传 nextLocatorOffset，保持 offset、limit、version 不变"),
  version: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("续读必传上一段的 version，版本失效时从头读取"),
});

export type ListProjectFilesInput = z.output<typeof listProjectFilesInput>;
export type GetProjectFileInput = z.output<typeof getProjectFileInput>;
export type ReadProjectFileInput = z.output<typeof readProjectFileInput>;
