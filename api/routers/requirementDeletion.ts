import { z } from "zod";
import { protectedQuery } from "../middleware";
import {
  deleteWithTasks,
  previewDelete,
} from "../application/project/deleteRequirement";

const target = z.object({
  projectId: z.number().int().positive(),
  requirementId: z.number().int().positive(),
});

export const requirementDeletionProcedures = {
  previewDelete: protectedQuery
    .input(target)
    .query(({ ctx, input }) => previewDelete(ctx.user, input)),
  deleteWithTasks: protectedQuery
    .input(target.extend({ confirmation: z.string().length(64) }))
    .mutation(({ ctx, input }) => deleteWithTasks(ctx.user, input)),
};
