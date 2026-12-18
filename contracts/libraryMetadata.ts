import { z } from "zod";
import { libraryStages } from "./libraryUpload";
export const libraryMetadataInput = z.object({
  sourceDocumentId: z.number().int().positive(),
  expectedVersion: z.number().int().nonnegative(),
  expectedProjectVersion: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(200).optional(),
  materialStage: z.string().refine(value => libraryStages.includes(value), "所属阶段无效").optional(),
  summary: z.string().trim().max(2000).nullable().optional(),
  occurredAt: z.coerce.date().optional(),
}).refine(value => [value.title, value.materialStage, value.summary, value.occurredAt].some(v => v !== undefined), "没有需要保存的内容");
export type LibraryMetadataInput = z.infer<typeof libraryMetadataInput>;
