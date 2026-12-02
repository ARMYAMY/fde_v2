import { z } from "zod";

export const architectureLimits = {
  fileBytes: 10 * 1024 * 1024,
  projectBytes: 200 * 1024 * 1024,
  perSection: 10,
  stagedHours: 24,
} as const;
export const ArchitectureProjectSchema = z.object({
  projectId: z.number().int().positive(),
});
export const ArchitectureDraftSchema = ArchitectureProjectSchema.extend({
  draftId: z.string().uuid(),
});
export const ArchitectureUploadSchema = ArchitectureDraftSchema.extend({
  key: z.string().uuid(),
});
export const ArchitectureReadSchema = ArchitectureProjectSchema.extend({
  version: z.number().int().positive().optional(),
});
export const ArchitectureOperationSchema = ArchitectureProjectSchema.extend({
  operationId: z.string().uuid(),
});
export const ArchitectureCommitSchema = ArchitectureDraftSchema.extend({
  expectedVersion: z.number().int().min(0),
  operationId: z.string().uuid(),
  system: z.array(z.string().uuid()).max(architectureLimits.perSection),
  business: z.array(z.string().uuid()).max(architectureLimits.perSection),
}).superRefine((value, ctx) => {
  const keys = [...value.system, ...value.business];
  if (new Set(keys).size !== keys.length)
    ctx.addIssue({ code: "custom", message: "同一张图片不能重复关联" });
});
export type ArchitectureCommit = z.infer<typeof ArchitectureCommitSchema>;
export type ArchitecturePicture = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};
export type ArchitectureSnapshot = {
  version: number;
  operationId: string | null;
  system: ArchitecturePicture[];
  business: ArchitecturePicture[];
};
