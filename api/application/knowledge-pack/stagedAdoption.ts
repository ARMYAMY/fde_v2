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

export async function adoptStaged(actor:Actor,input:Adoption,open:OpenStore) {
  const materials=input.materials;
  const message=selectionError(input);
  if (!materials || message) throw new TRPCError({code:"BAD_REQUEST",message:message ?? "缺少材料"});
  // Reauthorize the actual saved objects and compare the request before any reservation or file I/O.
  if (getReceipt(actor,input.requestId)) return adopt(actor,input);
  const store=open(actor,materials.draftId);
  const reviewId=submissionId(actor,input);
  const validate=(tx:AppTransaction)=>{
    const result=assembleMaterials(actor,materials.refs,"adopt",null,
      (_,ref)=>store.resolveIn(tx,ref,"adopt"));
    if (result.contentDigest!==materials.contentDigest ||
        result.content!==(input.visit?.transcriptText ?? input.project?.sourceText))
      throw new TRPCError({code:"CONFLICT",message:"材料正文或顺序已变化，请重新整理"});
  };
  const commit=(prepared?:PreparedOriginals)=>adopt(actor,input,{prepared,reviewId,validate});
  const selected=selectedOriginals(input);
  if (!selected.length) return commit();
  const target=input.project!.target;
  const authorizeIn=(tx:AppTransaction)=>{
    validate(tx);
    return !input.customerGroupId || (target.kind==="existing" && !input.visit) ||
      customerAssociationIn(tx)(actor,input.customerGroupId);
  };
  const key={actorId:actor.id,reviewId,requestId:input.requestId,requestHash:requestFingerprint(input)};
  const projectId=target.kind==="new" ? reserveProjectId(getDb(),key,authorizeIn) : target.id;
  return withProjectOriginals({target,projectId,customerGroupId:input.customerGroupId,key,
    selected,materials:store,authorizeIn},commit);
}
