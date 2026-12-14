import { z } from "zod";

export const exportModules = [
  ["overview", "项目概览", "01_项目概览.md"],
  ["plan", "项目计划", "02_项目计划.md"],
  ["requirements", "需求与任务", "03_需求与任务.md"],
  ["risks", "项目风险", "04_项目风险.md"],
  ["library", "资料库", "05_资料库.md"],
  ["repositories", "代码仓库", "06_代码仓库.md"],
] as const;
export type Section = (typeof exportModules)[number][0];

const selection = z
  .object({
    projectId: z.number().int().positive(),
    selected: z
      .array(
        z.enum([
          "overview",
          "plan",
          "requirements",
          "risks",
          "library",
          "repositories",
        ])
      )
      .max(exportModules.length)
      .refine(keys => new Set(keys).size === keys.length, "请勿重复选择模块"),
    history: z.boolean(),
    images: z.boolean(),
    format: z.enum(["md", "zip"]),
  })
  .strict();
export const projectExportInventorySchema = selection
  .pick({ projectId: true, history: true })
  .partial({ history: true });
export const projectExportSelectionSchema = selection;
export const projectExportExecutionSchema = selection
  .extend({ snapshot: z.string().regex(/^[0-9a-f]{64}$/) })
  .refine(v => v.selected.length > 0 || v.history, "请选择导出内容");
export type ProjectExportSelection = z.infer<typeof selection>;
export type ProjectExportExecution = z.infer<
  typeof projectExportExecutionSchema
>;
export function exportFilenamePart(text: string) {
  return (
    Array.from(text.normalize("NFC"), char =>
      char.charCodeAt(0) < 32 || /^[\ud800-\udfff]$/.test(char) ? "_" : char
    )
      .slice(0, 120)
      .join("")
      .replace(/[<>:"/\\|?*]/g, "_")
      .replace(/^\.+|[. ]+$/g, "")
      .trim() || "资料"
  );
}
export function exportProjectFilename(
  project: { name: string; code: string },
  format: ProjectExportSelection["format"]
) {
  return (
    exportFilenamePart([project.code, project.name, "项目资料"].join("-")) +
    "." +
    format
  );
}
