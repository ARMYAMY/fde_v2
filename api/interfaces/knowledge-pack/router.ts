import { createRouter, protectedQuery } from "../../middleware";
import { adoptionInput } from "@contracts/knowledgePack";
import { adopt, availableProjects } from "../../application/knowledge-pack/adopt";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";

export const knowledgePackRouter = createRouter({
  projects: protectedQuery.query(({ ctx }) => {
    assertProjectSpaceEnabled();
    return availableProjects(ctx.user);
  }),
  adopt: protectedQuery.input(adoptionInput).mutation(({ ctx, input }) => {
    if (input.project) assertProjectSpaceEnabled();
    return adopt(ctx.user, input);
  }),
});
