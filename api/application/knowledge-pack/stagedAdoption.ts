import { TRPCError } from "@trpc/server";
import type { Adoption } from "@contracts/knowledgePack";
import type { Actor } from "@db/repositories/knowledge-pack/adoption";
import { reserveProjectId } from "@db/repositories/knowledge-pack/projectMaterials";
import { getDb, type AppTransaction } from "../../queries/connection";
import { requestFingerprint } from "../../core/knowledge-pack/request";
import { selectionError } from "../../../domain/knowledge-pack/selection";
import { withProjectOriginals, type PreparedOriginals } from "../project/knowledgeOriginals";
import { assembleMaterials } from "./materials";
import type { materialStore } from "./stage";
import { customerAssociationIn } from "./customerAssociation";
import { selectedOriginals, submissionId } from "./projectAdoption";
import { getReceipt } from "./review";
import { adopt } from "./adopt";

export type OpenStore=(actor:Pick<Actor,"id"|"role">,draftId:string)=>ReturnType<typeof materialStore>;

export async function adoptStaged(actor:Actor,request:Adoption,open:OpenStore) {
  const materials=request.materials;
  if (!materials || request.project?.sourceText!==undefined || request.visit?.transcriptText!==undefined)
    throw new TRPCError({code:"BAD_REQUEST",message:"暂存材料仅接受固定引用"});
  // A lost response can be recovered after the temporary source expires.
  const requestHash=requestFingerprint(request);
  const prior=getReceipt(actor,request.requestId,requestHash);
  if (prior) {
    if (!("submission" in prior)) throw new TRPCError({code:"CONFLICT"});
    return {...prior,replay:true,analysisTaskId:null};
  }
  const store=open(actor,materials.draftId);
  const {content,contentDigest}=assembleMaterials(actor,materials.refs,"adopt",null,store.resolve);
  if (contentDigest!==materials.contentDigest)
    throw new TRPCError({code:"CONFLICT",message:"材料正文或顺序已变化，请重新整理"});
  const input:Adoption={...request,
    visit:request.visit && {...request.visit,transcriptText:content},
    project:request.project && {...request.project,sourceText:content},
  };
  const message=selectionError(input);
  if (message) throw new TRPCError({code:"BAD_REQUEST",message});
  const reviewId=submissionId(actor,input);
  const validate=(tx:AppTransaction)=>{
    const result=assembleMaterials(actor,materials.refs,"adopt",null,
      (_,ref)=>store.resolveIn(tx,ref,"adopt"));
    if (result.contentDigest!==materials.contentDigest ||
        result.content!==(input.visit?.transcriptText ?? input.project?.sourceText))
      throw new TRPCError({code:"CONFLICT",message:"材料正文或顺序已变化，请重新整理"});
  };
  const commit=(prepared?:PreparedOriginals)=>adopt(actor,input,{prepared,reviewId,validate,requestHash});
  const selected=selectedOriginals(input);
  if (!selected.length) return commit();
  const target=input.project!.target;
  const authorizeIn=(tx:AppTransaction)=>{
    return !input.customerGroupId || (target.kind==="existing" && !input.visit) ||
      customerAssociationIn(tx)(actor,input.customerGroupId);
  };
  const key={actorId:actor.id,reviewId,requestId:input.requestId,requestHash};
  const projectId=target.kind==="new" ? reserveProjectId(getDb(),key,authorizeIn) : target.id;
  return withProjectOriginals({target,projectId,customerGroupId:input.customerGroupId,key,
    selected,materials:store,authorizeIn},commit);
}
