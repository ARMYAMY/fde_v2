import { z } from "zod";
import { visitMaterialReferenceInput } from "./visitMaterialOrganization";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const uploadName = z.string().trim().min(1).max(255).regex(/^[^/\\]+$/);
export const confirmText = z.object({operationId:z.string().uuid(),sourceId:z.string().uuid(),
  version:z.number().int().positive(),digest,contentDigest:digest}).strict();
const stagedRef=z.object({kind:z.literal("staged"),sourceId:z.string().uuid(),version:z.number().int().positive(),
    digest,archiveOriginal:z.boolean()}).strict();
export const materialSelection = z.array(z.discriminatedUnion("kind", [
  visitMaterialReferenceInput.extend({kind:z.literal("visit"),digest}).strict(),
  stagedRef,
])).min(1).max(30);
export const stagedSelection=z.object({
  draftId:z.string().uuid(), refs:z.array(stagedRef).min(1).max(30),
}).strict();
export type StagedSelection=z.infer<typeof stagedSelection>;
export type MaterialRef = z.infer<typeof materialSelection>[number];
export type OriginalRef = Extract<MaterialRef,{kind:"staged"}>;

export function materialKey(ref:MaterialRef) {
  return ref.kind === "visit" ? ["visit",ref.customerGroupId,ref.visitId,ref.batchId,ref.version].join(":")
    : ["staged",ref.sourceId,ref.version].join(":");
}
