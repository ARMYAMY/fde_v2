import type { Adoption } from "@contracts/knowledgePack";
import type { PreparedOriginals } from "../project/knowledgeOriginals";
import type { OriginalSelection, KnowledgeItem, OverviewField } from "@contracts/projectKnowledge";
import type { AppTransaction } from "../../queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { fingerprint } from "../../core/knowledge-pack/request";
import { applyProjectKnowledgeIn } from "../project/projectKnowledge";

export function submissionId(actor:ProjectActor,input:Adoption) {
  return "submission-"+fingerprint({actor:actor.id,requestId:input.requestId});
}
export function selectedOriginals(input:Adoption):OriginalSelection[] {
  return (input.materials?.refs ?? []).filter(ref=>ref.archiveOriginal).map(({sourceId,version,digest})=>({
    kind:"source_document",operation:"attach",candidateKey:"original-"+sourceId,
    sourceRefs:[{sourceId,version,digest}],value:{},
  }));
}
export function writeProjectSelection(tx:AppTransaction,actor:ProjectActor,input:Adoption,customerGroupId:number,prepared?:PreparedOriginals) {
  const project = input.project!;
  const {changes,target} = project;
  const text = input.visit?.transcriptText ?? project.sourceText;
  const reviewId = submissionId(actor,input);
  const source = {sourceId:reviewId,version:1,digest:fingerprint(text ? {text} : {changes})};
  const sourceRefs = input.materials?.refs.map(({sourceId,version,digest})=>({sourceId,version,digest})) ?? [source];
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
    reviewId,requestId:input.requestId,customerGroupId,target,changes,changeRefs,items:[...items,...selectedOriginals(input)],sourceRefs,
  },prepared);
  return {...result,source};
}
