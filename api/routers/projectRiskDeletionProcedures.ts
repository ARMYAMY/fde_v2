import { riskDeletionInput, riskDeletionTarget } from "../../contracts/riskDeletion";
import { previewRiskDeletion, deleteRisk } from "../application/project/deleteRisk";
import { cleanupDeletedRiskImages, pendingDeletedRiskImages } from "../application/project/riskImages";
import { protectedQuery } from "../middleware";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import { projectActor } from "../services/projectMemoryAccess";

export const riskDeletionProcedures = {
  deletionCleanup: protectedQuery.input(riskDeletionTarget.pick({ projectId: true })).query(({ ctx, input }) => {
    assertProjectMemoryWriteEnabled();
    return pendingDeletedRiskImages(projectActor(ctx.user), input.projectId);
  }),
  deletionPreview: protectedQuery.input(riskDeletionTarget).query(({ ctx, input }) => {
    assertProjectMemoryWriteEnabled();
    return previewRiskDeletion(projectActor(ctx.user), input);
  }),
  delete: protectedQuery.input(riskDeletionInput).mutation(({ ctx, input }) => {
    assertProjectMemoryWriteEnabled();
    return deleteRisk(projectActor(ctx.user), input);
  }),
  retryDeletionCleanup: protectedQuery.input(riskDeletionTarget).mutation(({ ctx, input }) => {
    assertProjectMemoryWriteEnabled();
    return cleanupDeletedRiskImages(projectActor(ctx.user), input);
  }),
};
