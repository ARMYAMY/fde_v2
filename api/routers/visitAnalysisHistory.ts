import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getVisitAnalysisHistory, listVisitAnalysisHistory } from "../services/visitAnalysisHistory";
import { projectVisitContacts } from "../application/customer/contactPrivacyProjection";

const visitRef = z.object({ visitId: z.number().int().positive() });

export const visitAnalysisHistoryRouter = createRouter({
  list: protectedQuery.input(visitRef)
    .query(({ input, ctx }) => listVisitAnalysisHistory(ctx.user, input.visitId)),
  get: protectedQuery.input(visitRef.extend({ summaryId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => projectVisitContacts(input.visitId, await getVisitAnalysisHistory(ctx.user, input.visitId, input.summaryId))),
});
