import { z } from "zod";
import { ProjectUpdateSchema } from "./project";

export const packInput = z.object({
        slug: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        industry: z.string().max(100).optional(),
        summary: z.string().optional(),
        data: z.record(z.string(), z.unknown()),
        userId: z.number().optional(),
        meetingContext: z.string().optional(),
        visitNumber: z.number().int().optional(),
        visitPurpose: z.string().optional(),
        // v2.1 新增（均为可选，保证旧前端兼容）
        transcriptText: z.string().optional(),       // 拜访原稿（后端 AI 分析的原材料）
        transcriptSource: z.enum(["upload", "paste"]).optional(),
        customerGroupId: z.number().int().optional(), // 已有客户分组（下拉选择）
        newCustomerGroupName: z.string().max(200).optional(), // 或新建分组
        visitAt: z.number().int().optional(),         // 真实拜访时间（unix 秒）
      });
export type PackInput = z.infer<typeof packInput>;
export const projectFields = ["background", "objective", "scope", "acceptance", "currentSituation"] as const;
export const projectChanges = ProjectUpdateSchema.pick({
  background: true, objective: true, scope: true, acceptance: true, currentSituation: true,
}).strict();
export const adoptionInput = z.object({
  requestId: z.string().min(8).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  customerGroupId: z.number().int().positive().optional(),
  visit: packInput.optional(),
  project: z.object({
    target: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("new"), name: z.string().trim().min(1).max(200) }),
      z.object({ kind: z.literal("existing"), id: z.number().int().positive(), version: z.number().int().nonnegative() }),
    ]),
    changes: projectChanges,
    evidence: z.partialRecord(z.enum(projectFields), z.string().trim().max(500)).optional(),
  }).optional(),
}).strict();
export type Adoption = z.infer<typeof adoptionInput>;
