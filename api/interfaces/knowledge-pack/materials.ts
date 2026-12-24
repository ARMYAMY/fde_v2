import { z } from "zod";
import { createRouter, protectedQuery } from "../../middleware";
import type { CustomerActor } from "../../services/customerPolicy";
import type { materialStore } from "../../application/knowledge-pack/stage";
import { assembleMaterials } from "../../application/knowledge-pack/materials";
import { stagedSelection, confirmText, materialSelection, uploadName } from "@contracts/knowledgeMaterials";
import { visitMaterialVisitInput } from "@contracts/visitMaterialOrganization";

const draft = z.object({draftId:z.string().uuid()}).strict();
const operation = draft.extend({operationId:z.string().uuid()});
const file = operation.extend({name:uploadName,position:z.number().int().min(0).max(29),
  data:z.string().min(4).max(13_981_016)});
type Store = ReturnType<typeof materialStore>;

// The shared router provides a server-owned draft resolver, never an expiry or path from the client.
export function createMaterialRouter(open:(actor:CustomerActor,draftId:string)=>Store) {
  return createRouter({
    analyze:protectedQuery.input(stagedSelection).mutation(({ctx,input})=>
      assembleMaterials(ctx.user,input.refs,"analyze",null,open(ctx.user,input.draftId).resolve)),
    confirm:protectedQuery.input(draft.merge(confirmText)).mutation(({ctx,input})=>{
      const {draftId,...confirmation} = input;
      return open(ctx.user,draftId).confirm(confirmation);
    }),
    list:protectedQuery.input(draft).query(({ctx,input})=>open(ctx.user,input.draftId).list()),
    lookup:protectedQuery.input(operation).query(({ctx,input})=>
      open(ctx.user,input.draftId).lookup(input.operationId)),
    retry:protectedQuery.input(operation).mutation(({ctx,input})=>
      open(ctx.user,input.draftId).retry(input.operationId)),
    stage:protectedQuery.input(file).mutation(({ctx,input})=>{
      const {draftId,data,...meta} = input;
      const store = open(ctx.user,draftId);
      const bytes = Buffer.from(data,"base64");
      if (bytes.toString("base64") !== data) throw Error("材料编码不完整");
      return store.stage(meta,bytes);
    }),
    preview:protectedQuery.input(draft.extend({refs:materialSelection,visit:visitMaterialVisitInput.strict().nullable()}))
      .mutation(({ctx,input})=>assembleMaterials(ctx.user,input.refs,"preview",input.visit,
        open(ctx.user,input.draftId).resolve)),
  });
}
