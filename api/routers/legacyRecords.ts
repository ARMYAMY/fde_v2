import { z } from "zod";
import { LegacySourceTypeSchema } from "@contracts/legacyRecords";
import { createRouter, protectedQuery } from "../middleware";
import { listLegacyRecords } from "../repositories/legacyRecordRepository";
import { assertLegacyAssignmentEnabled } from "../services/featureFlags";
import {
  confirmLegacyAssignment,
  rejectLegacyAssignment,
  suggestLegacyAssignments,
} from "../services/legacyRecordService";

function actor(user: { id: number; role: string }) {
  return { id: user.id, role: user.role };
}

export const legacyRecordsRouter = createRouter({
  listByCustomer: protectedQuery
    .input(z.object({ customerGroupId: z.number().int().positive() }))
    .query(({ input, ctx }) => {
      assertLegacyAssignmentEnabled();
      return listLegacyRecords(actor(ctx.user), input.customerGroupId);
    }),

  suggestAssignments: protectedQuery
    .input(
      z.object({
        sourceType: LegacySourceTypeSchema,
        sourceId: z.number().int().positive(),
      })
    )
    .query(({ input, ctx }) => {
      assertLegacyAssignmentEnabled();
      return suggestLegacyAssignments(actor(ctx.user), input.sourceType, input.sourceId);
    }),

  confirmAssignment: protectedQuery
    .input(
      z.object({
        sourceType: LegacySourceTypeSchema,
        sourceId: z.number().int().positive(),
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        assignmentId: z.number().int().positive().optional(),
        expectedAssignmentVersion: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(({ input, ctx }) => {
      assertLegacyAssignmentEnabled();
      return confirmLegacyAssignment(actor(ctx.user), input);
    }),

  rejectAssignment: protectedQuery
    .input(
      z.object({
        assignmentId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(500),
      })
    )
    .mutation(({ input, ctx }) => {
      assertLegacyAssignmentEnabled();
      return rejectLegacyAssignment(actor(ctx.user), input);
    }),
});
