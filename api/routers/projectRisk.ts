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

const fields = z.object({
  description: z.string().trim().min(1).max(5000).optional(),
  impact: z.string().trim().max(5000).nullable().optional(),
  likelihood: z.enum(["high", "medium", "low"]).optional(),
  mitigation: z.string().trim().max(5000).nullable().optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
});

function nextRiskCode(
  tx: Parameters<Parameters<ReturnType<typeof database>["transaction"]>[0]>[0],
  projectId: number
) {
  const latest = tx
    .select({ code: projectRisks.code })
    .from(projectRisks)
    .where(eq(projectRisks.projectId, projectId))
    .orderBy(desc(projectRisks.code))
    .limit(1)
    .get();
  const n = latest ? Number.parseInt(latest.code.slice(5), 10) + 1 : 1;
  return `RISK-${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

export const projectRiskRouter = createRouter({
  ...riskPeopleProcedures,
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
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const created = tx
          .insert(projectRisks)
          .values({
            projectId: input.projectId,
            code: nextRiskCode(tx, input.projectId),
            description: input.description,
            impact: input.impact ?? null,
            likelihood: input.likelihood ?? "medium",
            mitigation: input.mitigation ?? null,
            ownerUserId: input.ownerUserId ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "risk",
          entityId: created.id,
          action: "risk.created",
          eventType: "project_state",
          title: `新增风险：${created.code}`,
          summary: created.description,
          uniqueKey: `project-risk:${created.id}:v0`,
          afterJson: {
            code: created.code,
            description: created.description,
            status: created.status,
          },
        });
        return created;
      });
    }),
  update: protectedQuery
    .input(
      fields.extend({
        riskId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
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
        "edit"
      );
      return database().transaction(tx => {
        const result = tx
          .update(projectRisks)
          .set({
            ...fields.parse(input),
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
          throw new TRPCError({
            code: "CONFLICT",
            message: "风险已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "risk",
          entityId: input.riskId,
          action: "risk.updated",
          eventType: "project_state",
          title: `更新风险：${rows[0].code}`,
          uniqueKey: `project-risk:${input.riskId}:v${input.expectedVersion + 1}`,
        });
        return { ok: true };
      });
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
