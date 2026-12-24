import { TRPCError } from "@trpc/server";
import { adoptStaged, type OpenStore } from "../../application/knowledge-pack/stagedAdoption";
import { createMaterialRouter } from "./materials";
import { z } from "zod";
import { reviewRound } from "@contracts/knowledgeReview";
import { visitMaterialResultInput } from "@contracts/visitMaterialOrganization";
import { prepareReview, getReview, getReceipt, commitRound, reviewAvailability } from "../../application/knowledge-pack/review";
import { createRouter, protectedQuery } from "../../middleware";
import { adoptionInput } from "@contracts/knowledgePack";
import { adopt, availableProjects } from "../../application/knowledge-pack/adopt";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";

// #382 supplies the actor-bound draft and storage policy at the composition root.
type DraftProvider={
  current:(actor:Parameters<OpenStore>[0])=>{draftId:string;canArchive:boolean}|null;
  open:OpenStore;
};
function unavailable():never {
  throw new TRPCError({code:"PRECONDITION_FAILED",message:"受保护材料暂存尚未启用"});
}
export const knowledgePackRouter = (snapshotRegistered:boolean,provider?:DraftProvider) => createRouter({
  currentDraft:protectedQuery.query(({ctx})=>provider && reviewAvailability(snapshotRegistered).review
    ? provider.current(ctx.user) : null),
  materials:createMaterialRouter(provider?.open ?? unavailable),
  availability:protectedQuery.query(()=>reviewAvailability(snapshotRegistered)),
  projects: protectedQuery.query(({ ctx }) => {
    assertProjectSpaceEnabled();
    return availableProjects(ctx.user);
  }),
  prepareReview: protectedQuery.input(visitMaterialResultInput.strict())
    .mutation(({ctx,input}) => prepareReview(ctx.user,input)),
  getReview: protectedQuery.input(z.union([z.object({reviewId:z.string().uuid()}).strict(),
    z.object({source:visitMaterialResultInput.strict()}).strict()]))
    .query(({ctx,input}) => getReview(ctx.user,input)),
  getReceipt: protectedQuery.input(z.object({requestId:z.string().uuid()}).strict())
    .query(({ctx,input}) => getReceipt(ctx.user,input.requestId)),
  adopt: protectedQuery.input(z.union([reviewRound,adoptionInput])).mutation(({ ctx, input }) => {
    if ("reviewId" in input) return {...commitRound(ctx.user,input),slug:null,analysisTaskId:null};
    if (input.project) assertProjectSpaceEnabled();
    if (input.materials) return adoptStaged(ctx.user,input,provider?.open ?? unavailable);
    return adopt(ctx.user, input);
  }),
});
