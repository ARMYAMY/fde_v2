import { visitFacts } from "../../../domain/knowledge-pack/facts";
import type { PackInput } from "@contracts/knowledgePack";
import { findVisitMaterialSubmission } from "@db/repositories/customer/visitMaterials";
import { TRPCError } from "@trpc/server";
import { hasCustomerFacts, type FrozenReview, type ItemRef } from "@db/repositories/knowledge-pack/reviews";
import type { AppTransaction } from "../../queries/connection";
import type { CustomerActor } from "../../services/customerPolicy";
import { fingerprint } from "../../core/knowledge-pack/request";
import { applyCustomerKnowledgeIn, knowledgeSnapshotIn } from "../customer/knowledgeSnapshot";
import { readMaterialCandidatesIn, reviewCommitmentsIn } from "../customer/commitmentAcceptance";
import { readConfirmedCommitmentsIn } from "../customer/confirmedCommitments";
import { readMaterialResultIn } from "../customer/visitMaterialOrganization";

// Only create fixed, unambiguous additions. Changes to existing commitments require
// the target/version and explicit field selection in the original visit editor.
export function adoptionContext(tx:AppTransaction, actor:CustomerActor, review:FrozenReview) {
  const source = review.source;
  const {result,originalSummary} = readMaterialResultIn(tx,actor,source);
  const facts = hasCustomerFacts(tx) ? knowledgeSnapshotIn(tx,actor,source.customerGroupId) : null;
  const commitments = readConfirmedCommitmentsIn(tx,actor,source);
  const bindings = readMaterialCandidatesIn(tx,actor,source).items;
  const token = fingerprint({reviewId:review.reviewId,version:review.version,
    snapshot:facts?.snapshotVersion ?? null,archive:commitments.archiveSnapshotVersion,bindings});
  const available = new Map<string,{kind:"need"|"commitment";content:string;candidateId:string;version:number}>();
  // Never let the generated snapshot overwrite edits made through the visit editor.
  if (JSON.stringify(result.summary)===JSON.stringify(originalSummary)) {
    const byId = new Map(result.candidates.map(row=>[row.id,row]));
    for (const [key,id] of Object.entries(review.identities)) {
      const candidate = byId.get(id);
      if (!candidate?.evidence || !candidate.content.trim()) continue;
      if (candidate.category==="need" && facts &&
        !facts.items.some(item=>item.fieldKey==="need" && item.value.trim()===candidate.content.trim()))
        available.set(key,{kind:"need",content:candidate.content,candidateId:id,version:result.analysisVersion});
      const binding = bindings.find(row=>row.candidateId===id);
      if (candidate.category==="commitment" && commitments.canWrite && commitments.canReview &&
        !commitments.relatedHistory.some(row=>row.candidateId===id && row.itemIds.length) &&
        binding?.hasFixedBinding && binding.operation==="create" && binding.status==="pending" &&
        binding.version!=null && binding.targetEntityId===null)
        available.set(key,{kind:"commitment",content:candidate.content,candidateId:id,version:binding.version});
    }
  }
  return {token,available,facts,commitments,result};
}

function stale():never {
  throw new TRPCError({code:"CONFLICT",message:"来源、候选或累计档案已变化，请重新核对"});
}

export function writeCustomerSelection(tx:AppTransaction,actor:CustomerActor,review:FrozenReview,
  selected:{candidateKey:string}[], expectedArchive?:string) {
  const {token,available,facts,commitments,result} = adoptionContext(tx,actor,review);
  if (token!==expectedArchive) stale();
  const rows = selected.map(({candidateKey})=>{
    const item=available.get(candidateKey);
    if (!item) stale();
    return {...item,candidateKey};
  });
  const refs:ItemRef[]=[];
  const {visitId,batchId,version,customerGroupId}=review.source;
  const needs=rows.filter(row=>row.kind==="need");
  if (needs.length) {
    if (!facts || new Set(needs.map(row=>row.content.trim())).size!==needs.length) stale();
    const saved=applyCustomerKnowledgeIn(tx,actor,{
      customerGroupId,reviewId:review.reviewId,source:{visitId,batchId,version},
      expectedSnapshotVersion:facts.snapshotVersion,items:needs.map(row=>({
        candidateKey:row.candidateKey,fieldKey:"need",operation:"create",value:row.content,
      })),
    });
    for (const row of saved.itemRefs) refs.push({candidateKey:row.candidateKey,id:row.itemId,version:row.revision});
  }
  const actions=rows.filter(row=>row.kind==="commitment");
  let reviewToken=review.reviewToken;
  if (actions.length) {
    const saved=reviewCommitmentsIn(tx,actor,{
      ...review.source,analysisVersion:review.analysisVersion,expectedTaskVersion:review.taskVersion,
      expectedReviewToken:review.reviewToken,summary:result.summary,
      archiveSnapshotVersion:commitments.archiveSnapshotVersion,
      decisions:actions.map(row=>({candidateId:row.candidateId,candidateVersion:review.analysisVersion,
        expectedCandidateVersion:row.version,operation:"create"})),
    });
    reviewToken=saved.reviewToken;
    for (const row of actions) {
      const decision=saved.decisions.find(item=>item.candidateId===row.candidateId);
      if (!decision?.actionItemId || decision.version==null) stale();
      refs.push({candidateKey:row.candidateKey,id:decision.actionItemId,version:decision.version});
    }
  }
  return {refs,reviewToken};
}

export function writeVisitFacts(tx:AppTransaction,actor:CustomerActor,visit:PackInput,customerGroupId:number,
  visitId:number,slug:string,reviewId:string) {
  const selection=visit.archive;
  if (!selection) return [];
  if (!hasCustomerFacts(tx)) stale();
  const batch=findVisitMaterialSubmission(tx,visitId,slug);
  if (!batch || batch.version!==1) stale();
  const snapshot=knowledgeSnapshotIn(tx,actor,customerGroupId);
  if (visit.customerGroupId ? snapshot.snapshotVersion!==selection.expectedSnapshotVersion
    : selection.expectedSnapshotVersion!==undefined) stale();
  const options=visitFacts(visit.data);
  const seen=new Set<string>();
  const items=selection.choices.map(({key,value})=>{
    const item=options.find(f=>f.key===key && f.value===value);
    if (!item) stale();
    const fieldKey=item.field;
    const match=fieldKey+"-"+value;
    if (seen.has(match) || snapshot.items.some(i=>i.fieldKey===fieldKey && i.value===value)) stale();
    seen.add(match);
    // Only singletons have a deterministic update target. Other matches require separate review.
    const old=(fieldKey==="overview" || fieldKey==="profile")
      ? snapshot.items.find(i=>i.fieldKey===fieldKey) : undefined;
    return {fieldKey,value,candidateKey:key,...(old ?
      {operation:"update" as const,itemId:old.itemId,expectedVersion:old.revision} :
      {operation:"create" as const})};
  });
  return applyCustomerKnowledgeIn(tx,actor,{reviewId,customerGroupId,items,
    source:{visitId,batchId:batch.batchId,version:1},expectedSnapshotVersion:snapshot.snapshotVersion}).itemRefs;
}
