import {
  projectExportExecutionSchema,
  projectExportInventorySchema,
} from "../../contracts/projectExport";
import { createRouter, protectedQuery } from "../middleware";
import { projectActor } from "../services/projectMemoryAccess";
import {
  getExportInventory,
  requireExportInventory,
} from "../application/project/exportInventory";

export const projectExportRouter = createRouter({
  inventory: protectedQuery
    .input(projectExportInventorySchema)
    .query(({ ctx, input }) =>
      getExportInventory(projectActor(ctx.user), input.projectId, input.history)
    ),
  verify: protectedQuery
    .input(projectExportExecutionSchema)
    .mutation(({ ctx, input }) => {
      const { snapshot } = requireExportInventory(
        projectActor(ctx.user),
        input
      );
      return { snapshot };
    }),
});
