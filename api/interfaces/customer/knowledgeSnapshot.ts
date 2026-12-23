import { knowledgeGroup } from "@contracts/customerKnowledge";
import { protectedQuery } from "../../middleware";
import { knowledgeSnapshot } from "../../application/customer/knowledgeSnapshot";

// Mounted by the owner of customerGroup after #382 installs the revision table.
export const knowledgeSnapshotProcedure = protectedQuery.input(knowledgeGroup)
  .query(({ctx,input}) => knowledgeSnapshot(ctx.user,input.customerGroupId));
