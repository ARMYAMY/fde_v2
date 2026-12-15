import { accessSearchInput } from "@contracts/accessSearch";
import { searchAccessTargets } from "../../application/access/search";
import { createRouter, protectedQuery } from "../../middleware";

export const accessRequestRouter = createRouter({
  searchTargets: protectedQuery.input(accessSearchInput)
    .query(({ ctx, input }) => searchAccessTargets(ctx.user, input)),
});
