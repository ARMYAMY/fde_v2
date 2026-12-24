import { stagedSelection } from "./knowledgeMaterials";
import { z } from "zod";
import { ProjectUpdateSchema } from "./project";
import { MAX_VISIT_MATERIAL_LENGTH } from "./visitMaterials";

export const archiveSelection=z.object({
  expectedSnapshotVersion:z.string().min(1).max(160).optional(),
  choices:z.array(z.object({key:z.string().max(64),value:z.string().trim().min(1).max(5000)}).strict()).min(1).max(100),
}).strict();
export type ArchiveSelection=z.infer<typeof archiveSelection>;

export const packInput = z.object({
        slug: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        industry: z.string().max(100).optional(),
        summary: z.string().optional(),
        data: z.record(z.string(), z.unknown()),
        userId: z.number().optional(),
        archive:archiveSelection.optional(),
        participants: z.string().trim().max(500).optional(),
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
const candidate = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const proposedProjectItem = z.object({
  key: candidate, kind: z.enum(["requirement","task","risk"]),
  text: z.string().trim().min(1).max(200), quote: z.string().trim().min(1).max(500),
  requirement: z.union([candidate,z.number().int().positive()]).optional(),
}).strict();
export type ProposedProjectItem = z.infer<typeof proposedProjectItem>;
const requestId = z.string().min(8).max(100).regex(/^[a-zA-Z0-9_-]+$/);
export const compatiblePack = packInput.extend({requestId:requestId.optional()});
export const adoptionInput = z.object({
  requestId,
  materials:stagedSelection.extend({contentDigest:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  customerGroupId: z.number().int().positive().optional(),
  visit: packInput.optional(),
  project: z.object({
    target: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("new"), name: z.string().trim().min(1).max(200) }),
      z.object({ kind: z.literal("existing"), id: z.number().int().positive(), version: z.number().int().nonnegative() }),
    ]),
    changes: projectChanges,
    sourceText: z.string().min(1).max(MAX_VISIT_MATERIAL_LENGTH).optional(),
    items: z.array(proposedProjectItem).max(100).optional(),
    evidence: z.partialRecord(z.enum(projectFields), z.string().trim().max(500)).optional(),
  }).optional(),
}).strict();
export type Adoption = z.infer<typeof adoptionInput>;
