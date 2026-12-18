import { inboxQuery } from "@contracts/accessInbox";
import { accessInbox, accessBadge } from "../../application/access/inbox";
import { accessDecision, delegatedDecision } from "@contracts/accessDecision";
import { decideAccessRequest } from "../../application/access/decide";
import { accessSubmission } from "@contracts/accessSubmission";
import { submitAccessRequest } from "../../application/access/submit";
import { accessSearchInput } from "@contracts/accessSearch";
import { searchAccessTargets } from "../../application/access/search";
import { adminQuery, createRouter, protectedQuery } from "../../middleware";

export const accessRequestRouter = createRouter({
  inbox: protectedQuery.input(inboxQuery).query(({ ctx, input }) => accessInbox(ctx.user, input)),
  pendingCount: protectedQuery.query(({ ctx }) => accessBadge(ctx.user.id)),
  decideForOwner: adminQuery.input(delegatedDecision)
    .mutation(({ ctx, input }) => decideAccessRequest(ctx.user.id, input, input.expectedOwnerId)),
  decide: protectedQuery.input(accessDecision)
    .mutation(({ ctx, input }) => decideAccessRequest(ctx.user.id, input)),
  submit: protectedQuery.input(accessSubmission)
    .mutation(({ ctx, input }) => submitAccessRequest(ctx.user.id, input)),
  searchTargets: protectedQuery.input(accessSearchInput)
    .query(({ ctx, input }) => searchAccessTargets(ctx.user, input)),
});
