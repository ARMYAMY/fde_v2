import { z } from "zod";

export const techStackLimits = { rows: 100, field: 200 } as const;

const field = z.string()
  .refine(text => text.length <= 2 * techStackLimits.field &&
    Array.from(text).length <= techStackLimits.field, "每个字段最多填写 200 个字")
  .transform(text => text.trim());

const rowSchema = z.object({
  id: z.string().uuid(),
  item: field,
  selection: field,
  version: field,
  purpose: field,
}).superRefine((row, ctx) => {
  if (!row.item && (row.selection || row.version || row.purpose))
    ctx.addIssue({ code: "custom", path: ["item"], message: "请填写技术项名称" });
});
export type TechStackRow = z.output<typeof rowSchema>;

const submittedRows = z.array(rowSchema).superRefine((rows, ctx) => {
  const ids = new Set<string>();
  let count = 0;
  rows.forEach((row, index) => {
    if (ids.has(row.id))
      ctx.addIssue({ code: "custom", path: [index, "id"], message: "同一技术栈行不能重复提交" });
    ids.add(row.id);
    if (row.item) count++;
  });
  if (count > techStackLimits.rows)
    ctx.addIssue({ code: "custom", message: "技术栈最多保存 100 行" });
});

// An editor can omit blank additions. The write use case also needs blank row IDs
// so it can distinguish a new placeholder from an existing row cleared by mistake.
export const TechStackRowsSchema = submittedRows.transform(rows => rows.filter(row => row.item));
export const TechStackProjectSchema = z.object({ projectId: z.number().int().positive() });
export const SaveTechStackSchema = TechStackProjectSchema.extend({
  expectedVersion: z.number().int().nonnegative(),
  operationId: z.string().uuid(),
  rows: submittedRows,
});
export type SaveTechStackInput = z.output<typeof SaveTechStackSchema>;
