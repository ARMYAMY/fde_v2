import { z } from "zod";
import { reviewRound } from "@contracts/knowledgeReview";
import { visitMaterialResultInput } from "@contracts/visitMaterialOrganization";
import { prepareReview, getReview, getReceipt, commitRound, reviewAvailability } from "../../application/knowledge-pack/review";
import { createRouter, protectedQuery } from "../../middleware";
import { adoptionInput } from "@contracts/knowledgePack";
import { adopt, availableProjects } from "../../application/knowledge-pack/adopt";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";

export const knowledgePackRouter = (snapshotRegistered:boolean) => createRouter({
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
    return adopt(ctx.user, input);
  }),
});
