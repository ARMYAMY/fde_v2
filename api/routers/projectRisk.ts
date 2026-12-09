import { riskDeletionProcedures } from "./projectRiskDeletionProcedures";
import { riskEditFields } from "../../contracts/riskEditing";
import { createRisk, getRiskCreateDefaults, updateRisk } from "../application/project/riskOperations";
import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { riskPeopleProcedures } from "./projectRiskPeopleProcedures";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import { projectActor } from "../services/projectMemoryAccess";
import { riskStatusInput } from "../../contracts/riskStatus";
import { changeRiskStatus, readProjectRisks } from "../application/project/riskStatus";

const fields = riskEditFields;

export const projectRiskRouter = createRouter({
  ...riskDeletionProcedures,
  ...riskPeopleProcedures,
  createDefaults: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      return getRiskCreateDefaults(projectActor(ctx.user), input.projectId);
    }),
  list: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(({ input, ctx }) => readProjectRisks(projectActor(ctx.user), input.projectId)),
  create: protectedQuery
    .input(
      fields.required({ description: true }).extend({
        operationId: z.string().uuid().optional(),
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      return createRisk(projectActor(ctx.user), input);
    }),
  update: protectedQuery
    .input(
      fields.extend({
        operationId: z.string().uuid().optional(),
        riskId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      return updateRisk(projectActor(ctx.user), input);
    }),
  changeStatus: protectedQuery.input(riskStatusInput).mutation(({ input, ctx }) => {
    assertProjectMemoryWriteEnabled();
    return changeRiskStatus(projectActor(ctx.user), input);
  }),
});
