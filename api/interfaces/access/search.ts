import { accessSubmission } from "@contracts/accessSubmission";
import { submitAccessRequest } from "../../application/access/submit";
import { accessSearchInput } from "@contracts/accessSearch";
import { searchAccessTargets } from "../../application/access/search";
import { createRouter, protectedQuery } from "../../middleware";

export const accessRequestRouter = createRouter({
  submit: protectedQuery.input(accessSubmission)
    .mutation(({ ctx, input }) => submitAccessRequest(ctx.user.id, input)),
  searchTargets: protectedQuery.input(accessSearchInput)
    .query(({ ctx, input }) => searchAccessTargets(ctx.user, input)),
});
