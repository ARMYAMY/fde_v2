import { z } from "zod";
import { protectedQuery } from "../middleware";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import { projectActor } from "../services/projectMemoryAccess";
import { assignRiskPeople, readProjectRiskPeople } from "../application/project/riskPeople";

export const riskPeopleProcedures = {
  people: protectedQuery.input(z.object({ projectId: z.number().int().positive() }))
    .query(({ input, ctx }) => readProjectRiskPeople(projectActor(ctx.user), input.projectId)),
  assignPeople: protectedQuery.input(z.object({ riskId: z.number().int().positive(),
    expectedVersion: z.number().int().nonnegative(), ownerUserId: z.number().int().positive().nullable(),
    collaboratorIds: z.array(z.number().int().positive()).max(500) }).strict())
    .mutation(({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      return assignRiskPeople(projectActor(ctx.user), input);
    }),
};
