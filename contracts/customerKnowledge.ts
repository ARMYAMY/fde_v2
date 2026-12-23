import { z } from "zod";

const id = z.number().int().positive();
const key = z.string().trim().min(1).max(160);
export const knowledgeGroup = z.object({customerGroupId:id}).strict();
export const knowledgeSource = z.object({visitId:id, batchId:id, version:id}).strict();
export const factField = z.enum(["overview","profile","need","contact","pain","poc","talk"]);
const item = z.object({
  candidateKey:key, fieldKey:factField, operation:z.enum(["create","update","addEvidence","remove"]),
  itemId:key.optional(), expectedVersion:id.optional(), value:z.string().trim().min(1).max(5000).optional(),
}).strict();

export const knowledgeChange = knowledgeGroup.extend({
  expectedSnapshotVersion:key, reviewId:key.max(128), source:knowledgeSource,
  items:z.array(item).min(1).max(100),
});
export type KnowledgeChange = z.infer<typeof knowledgeChange>;
export type Source = z.infer<typeof knowledgeSource>;
export type FactField = z.infer<typeof factField>;
export type KnowledgeSnapshot = {
  customerGroupId:number;
  snapshotVersion:string;
  deletedSlots?:Array<{fieldKey:"overview"|"profile";itemId:"main";revision:number}>;
  items:Array<{fieldKey:FactField; itemId:string; revision:number; value:string; sourceRefs:Source[]}>;
};
