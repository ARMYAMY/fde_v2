import type { Adoption } from "@contracts/knowledgePack";
import type { KnowledgeItem, OverviewField } from "@contracts/projectKnowledge";
import type { AppTransaction } from "../../queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { fingerprint } from "../../core/knowledge-pack/request";
import { applyProjectKnowledgeIn } from "../project/projectKnowledge";

// New input has no existing material ID. Bind to the immutable submission receipt,
// never let this path claim a stored batch, an attachment or another user's source.
export function writeProjectSelection(tx:AppTransaction,actor:ProjectActor,input:Adoption,customerGroupId:number) {
  const project = input.project!;
  const {changes,target} = project;
  const text = input.visit?.transcriptText ?? project.sourceText;
  const reviewId = "submission-"+fingerprint({actor:actor.id,requestId:input.requestId});
  const source = {sourceId:reviewId,version:1,digest:fingerprint(text ? {text} : {changes})};
  const sourceRefs = [source];
  const changeRefs = Object.fromEntries((Object.keys(changes) as OverviewField[]).map(field=>
    [field,{candidateKey:"overview-"+field,sourceRefs}]));
  const items = (project.items ?? []).map((item):KnowledgeItem=>{
    const base = {operation:"create" as const,candidateKey:"item-"+item.key,sourceRefs};
    if (item.kind === "risk") return {...base,kind:"risk",value:{description:item.text}};
    if (item.kind === "requirement") return {...base,kind:"requirement",value:{title:item.text}};
    const requirementRef = typeof item.requirement === "number"
      ? {id:item.requirement} : {candidateKey:"item-"+item.requirement};
    return {...base,kind:"task",value:{title:item.text,requirementRef}};
  });
  const result = applyProjectKnowledgeIn(tx,actor,{
    reviewId,requestId:input.requestId,customerGroupId,target,changes,changeRefs,items,sourceRefs,
  });
  return {...result,source};
}
