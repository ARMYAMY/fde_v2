import { riskEditFields } from "../../contracts/riskEditing";
import { createRisk, getRiskCreateDefaults, updateRisk } from "../application/project/riskOperations";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { projectRisks } from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import { riskPeopleProcedures } from "./projectRiskPeopleProcedures";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const fields = riskEditFields;

export const projectRiskRouter = createRouter({
  ...riskPeopleProcedures,
  createDefaults: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      return getRiskCreateDefaults(projectActor(ctx.user), input.projectId);
    }),
  list: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      return database()
        .select()
        .from(projectRisks)
        .where(eq(projectRisks.projectId, input.projectId))
        .orderBy(desc(projectRisks.id));
    }),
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
  changeStatus: protectedQuery
    .input(
      z.object({
        riskId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        status: z.enum(["open", "mitigating", "closed"]),
        note: z.string().trim().max(1000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const rows = await database()
        .select()
        .from(projectRisks)
        .where(eq(projectRisks.id, input.riskId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].projectId,
        "manage"
      );
      return database().transaction(tx => {
        const result = tx
          .update(projectRisks)
          .set({
            status: input.status,
            mitigation: input.note ?? rows[0].mitigation,
            version: sql`${projectRisks.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectRisks.id, input.riskId),
              eq(projectRisks.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "风险状态已变化" });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "risk",
          entityId: input.riskId,
          action: "risk.status_changed",
          eventType: "project_state",
          title: `风险状态变化：${rows[0].code} → ${input.status}`,
          summary: input.note,
          uniqueKey: `project-risk:${input.riskId}:status:${input.expectedVersion + 1}`,
        });
        return { ok: true };
      });
    }),
});
