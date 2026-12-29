import { reviewGrant, reviewMembership, reopenProject } from "@contracts/accessLifecycle";
import { confirmInternalAccess, reviewFormerMember, reviewReadGrant } from "../../application/access/lifecycle";
import { createRouter, protectedQuery } from "../../middleware";

export const accessLifecycleRouter = createRouter({
  reviewGrant: protectedQuery.input(reviewGrant).mutation(({ ctx, input }) => reviewReadGrant(ctx.user.id, input)),
  reviewMembership: protectedQuery.input(reviewMembership).mutation(({ ctx, input }) => reviewFormerMember(ctx.user.id, input)),
  reopenProject: protectedQuery.input(reopenProject)
    .mutation(({ ctx, input }) => confirmInternalAccess(ctx.user.id, input.projectId, input.restorationId)),
});
