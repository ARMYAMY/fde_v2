import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getVisitAnalysisHistory, listVisitAnalysisHistory } from "../services/visitAnalysisHistory";

const visitRef = z.object({ visitId: z.number().int().positive() });

export const visitAnalysisHistoryRouter = createRouter({
  list: protectedQuery.input(visitRef)
    .query(({ input, ctx }) => listVisitAnalysisHistory(ctx.user, input.visitId)),
  get: protectedQuery.input(visitRef.extend({ summaryId: z.number().int().positive() }))
    .query(({ input, ctx }) => getVisitAnalysisHistory(ctx.user, input.visitId, input.summaryId)),
});
