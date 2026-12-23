import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { materialKey, materialSelection, type MaterialRef, type OriginalRef } from "@contracts/knowledgeMaterials";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import type { VisitMaterialReference } from "@contracts/visitMaterialOrganization";
import type { CustomerActor } from "../../services/customerPolicy";
import { getMaterialBatch } from "../customer/visitMaterialOrganization";

export function materialDigest(bytes:Uint8Array|string) {
  return createHash("sha256").update(bytes).digest("hex");
}

// Resolve again for each use, never rely on a cached client preview or accept a path.
export function visitSource(actor:CustomerActor,ref:VisitMaterialReference) {
  const batch = getMaterialBatch(actor,ref);
  const {customerGroupId,visitId,batchId,version} = ref;
  return {ref:{kind:"visit" as const,customerGroupId,visitId,batchId,version,digest:materialDigest(batch.content)},
    content:batch.content,canOrganize:batch.canOrganize,canReview:batch.canReview};
}

type Purpose = "preview"|"analyze"|"adopt";
type Resolve = (actor:CustomerActor,ref:OriginalRef,purpose:Purpose) => {
  sourceId:string; version:number; digest:string; content:string; expiresAt:number;
  canArchive:boolean; status:"ready"|"failed"|"pending"; reviewRequired?:boolean;
} | null;

function unavailable():never {
  throw new TRPCError({code:"PRECONDITION_FAILED",message:"材料失效、无权访问或版本已变化，请重新选择并核对"});
}

// resolve is supplied by the protected draft store. It checks draft membership, actor and purpose.
// Recovery is read-only: it never uploads, launches a parser, calls a model or creates a visit.
export function assembleMaterials(actor:CustomerActor,raw:MaterialRef[],purpose:Purpose,
  visit:Pick<VisitMaterialReference,"visitId"|"customerGroupId">|null,resolve:Resolve) {
  const refs = materialSelection.parse(raw);
  const seen = new Set<string>();
  const parts:string[] = [];
  const originals:OriginalRef[] = [];
  const spans:Array<{ref:MaterialRef;start:number;end:number}> = [];
  let end = 0;
  for (const ref of refs) {
    const key = materialKey(ref);
    if (seen.has(key)) throw new TRPCError({code:"BAD_REQUEST",message:"同一材料版本不能重复选择"});
    seen.add(key);
    let text:string;
    if (ref.kind === "visit") {
      if (!visit || ref.visitId !== visit.visitId || ref.customerGroupId !== visit.customerGroupId) unavailable();
      const source = visitSource(actor,ref);
      if (source.ref.digest !== ref.digest || (purpose === "analyze" && !source.canOrganize) ||
        (purpose === "adopt" && !source.canReview)) unavailable();
      text = source.content;
    } else {
      const current = resolve(actor,ref,purpose);
      if (!current || (current.reviewRequired && purpose !== "preview") ||
        current.sourceId !== ref.sourceId || current.version !== ref.version ||
        current.digest !== ref.digest || !Number.isFinite(current.expiresAt) || current.expiresAt <= Date.now() ||
        current.status !== "ready" || (ref.archiveOriginal && !current.canArchive)) unavailable();
      if (ref.archiveOriginal) originals.push(ref);
      text = current.content;
    }
    const start = end + (parts.length ? 2 : 0);
    end = start + text.length;
    if (!text.trim() || end > MAX_VISIT_MATERIAL_LENGTH)
      throw new TRPCError({code:"BAD_REQUEST",message:"正文为空或合并后超出长度限制"});
    spans.push({ref,start,end});
    parts.push(text);
  }
  const content = parts.join("\n\n");
  return {content,spans,originals,contentDigest:materialDigest(content)};
}
