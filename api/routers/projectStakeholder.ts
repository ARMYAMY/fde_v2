import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { projectStakeholders } from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import { assertProjectMemoryWriteEnabled } from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const fields = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  title: z.string().trim().max(200).nullable().optional(),
  projectRole: z.string().trim().max(200).nullable().optional(),
  concerns: z.string().trim().max(5000).nullable().optional(),
  influence: z.enum(["high", "medium", "low"]).optional(),
  attitude: z.enum(["supportive", "neutral", "opposed", "unknown"]).optional(),
  lastInteractionAt: z.coerce.date().nullable().optional(),
});

export const projectStakeholderRouter = createRouter({
  list: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        includeArchived: z.boolean().default(false),
      })
    )
    .query(async ({ input, ctx }) => {
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      return database()
        .select()
        .from(projectStakeholders)
        .where(
          and(
            eq(projectStakeholders.projectId, input.projectId),
            ...(input.includeArchived
              ? []
              : [sql`${projectStakeholders.archivedAt} IS NULL`])
          )
        )
        .orderBy(desc(projectStakeholders.id));
    }),
  create: protectedQuery
    .input(
      fields.required({ name: true }).extend({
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
          .insert(projectStakeholders)
          .values({
            projectId: input.projectId,
            name: input.name,
            title: input.title ?? null,
            projectRole: input.projectRole ?? null,
            concerns: input.concerns ?? null,
            influence: input.influence ?? "medium",
            attitude: input.attitude ?? "neutral",
            lastInteractionAt: input.lastInteractionAt ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "stakeholder",
          entityId: created.id,
          action: "stakeholder.created",
          eventType: "project_state",
          title: `新增项目关键人：${created.name}`,
          summary: created.projectRole,
          uniqueKey: `project-stakeholder:${created.id}:v0`,
          afterJson: {
            name: created.name,
            title: created.title,
            projectRole: created.projectRole,
          },
        });
        return created;
      });
    }),
  update: protectedQuery
    .input(
      fields.extend({
        stakeholderId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const rows = await database()
        .select()
        .from(projectStakeholders)
        .where(eq(projectStakeholders.id, input.stakeholderId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "关键人不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].projectId,
        "edit"
      );
      return database().transaction(tx => {
        const result = tx
          .update(projectStakeholders)
          .set({
            ...fields.parse(input),
            version: sql`${projectStakeholders.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectStakeholders.id, input.stakeholderId),
              eq(projectStakeholders.version, input.expectedVersion),
              sql`${projectStakeholders.archivedAt} IS NULL`
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "关键人已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "stakeholder",
          entityId: input.stakeholderId,
          action: "stakeholder.updated",
          eventType: "project_state",
          title: `更新关键人：${input.name ?? rows[0].name}`,
          uniqueKey: `project-stakeholder:${input.stakeholderId}:v${input.expectedVersion + 1}`,
        });
        return { ok: true };
      });
    }),
  archive: protectedQuery
    .input(
      z.object({
        stakeholderId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const rows = await database()
        .select()
        .from(projectStakeholders)
        .where(eq(projectStakeholders.id, input.stakeholderId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "关键人不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].projectId,
        "manage"
      );
      return database().transaction(tx => {
        const result = tx
          .update(projectStakeholders)
          .set({
            archivedAt: new Date(),
            version: sql`${projectStakeholders.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectStakeholders.id, input.stakeholderId),
              eq(projectStakeholders.version, input.expectedVersion),
              sql`${projectStakeholders.archivedAt} IS NULL`
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "关键人状态已变化",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "stakeholder",
          entityId: input.stakeholderId,
          action: "stakeholder.archived",
          eventType: "project_state",
          title: `归档关键人：${rows[0].name}`,
          uniqueKey: `project-stakeholder:${input.stakeholderId}:archived`,
        });
        return { ok: true };
      });
    }),
});
