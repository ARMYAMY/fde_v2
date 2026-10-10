import { TRPCError } from "@trpc/server";
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { projectEvents, sourceDocuments } from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import {
  assertProjectSpaceEnabled,
  assertProjectMemoryWriteEnabled,
} from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const SourceType = z.enum([
  "meeting",
  "note",
  "email_summary",
  "external_link",
  "test_report",
  "other",
]);
const baseSource = z.object({
  projectId: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(2000).nullable().optional(),
  occurredAt: z.coerce.date(),
  expectedProjectVersion: z.number().int().nonnegative(),
});

function publicSource<T extends typeof sourceDocuments.$inferSelect>(
  item: T,
  canReadRaw: boolean
) {
  return canReadRaw
    ? item
    : {
        ...item,
        contentText: null,
        externalUrl: null,
        storageKey: null,
        originalFileName: null,
      };
}

export const projectMemoryRouter = createRouter({
  timeline: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        eventTypes: z.array(z.string().max(50)).max(20).optional(),
        cursor: z
          .object({
            occurredAt: z.coerce.date(),
            id: z.number().int().positive(),
          })
          .optional(),
        limit: z.number().int().min(1).max(100).default(30),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const filters = [eq(projectEvents.projectId, input.projectId)];
      if (input.eventTypes?.length)
        filters.push(
          sql`${projectEvents.eventType} IN (${sql.join(
            input.eventTypes.map(v => sql`${v}`),
            sql`,`
          )})`
        );
      if (input.cursor)
        filters.push(
          or(
            lt(projectEvents.occurredAt, input.cursor.occurredAt),
            and(
              eq(projectEvents.occurredAt, input.cursor.occurredAt),
              lt(projectEvents.id, input.cursor.id)
            )
          )!
        );
      const rows = await database()
        .select()
        .from(projectEvents)
        .where(and(...filters))
        .orderBy(desc(projectEvents.occurredAt), desc(projectEvents.id))
        .limit(input.limit + 1);
      const items = rows.slice(0, input.limit);
      const last = items.at(-1);
      return {
        items,
        nextCursor:
          rows.length > input.limit && last
            ? { occurredAt: last.occurredAt, id: last.id }
            : undefined,
      };
    }),

  listSources: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        includeArchived: z.boolean().default(false),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const rows = await database()
        .select()
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.projectId, input.projectId),
            ...(input.includeArchived
              ? []
              : [sql`${sourceDocuments.archivedAt} IS NULL`])
          )
        )
        .orderBy(desc(sourceDocuments.occurredAt), desc(sourceDocuments.id));
      return {
        items: rows.map(row => publicSource(row, access.canReadRaw)),
        canReadRaw: access.canReadRaw,
      };
    }),

  createTextSource: protectedQuery
    .input(
      baseSource.extend({
        sourceType: SourceType.exclude(["external_link"]),
        contentText: z.string().trim().min(1).max(200_000),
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
          .insert(sourceDocuments)
          .values({
            projectId: input.projectId,
            customerGroupId: access.project.customerGroupId,
            sourceType: input.sourceType,
            title: input.title,
            summary: input.summary ?? null,
            contentText: input.contentText,
            occurredAt: input.occurredAt,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "source_document",
          entityId: created.id,
          action: "source.created",
          eventType: "source",
          title: `新增资料：${created.title}`,
          summary: created.summary,
          occurredAt: created.occurredAt,
          uniqueKey: `source:${created.id}:v0`,
          afterJson: {
            id: created.id,
            sourceType: created.sourceType,
            title: created.title,
          },
        });
        return created;
      });
    }),

  createLinkSource: protectedQuery
    .input(
      baseSource.extend({
        sourceType: z.literal("external_link"),
        externalUrl: z.string().url().max(2000),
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
          .insert(sourceDocuments)
          .values({
            projectId: input.projectId,
            customerGroupId: access.project.customerGroupId,
            sourceType: input.sourceType,
            title: input.title,
            summary: input.summary ?? null,
            externalUrl: input.externalUrl,
            occurredAt: input.occurredAt,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "source_document",
          entityId: created.id,
          action: "source.created",
          eventType: "source",
          title: `新增链接：${created.title}`,
          summary: created.summary,
          occurredAt: created.occurredAt,
          uniqueKey: `source:${created.id}:v0`,
          afterJson: { id: created.id, externalUrl: created.externalUrl },
        });
        return created;
      });
    }),

  updateSourceMetadata: protectedQuery
    .input(
      z.object({
        sourceDocumentId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200),
        summary: z.string().trim().max(2000).nullable(),
        occurredAt: z.coerce.date(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const current = await database()
        .select()
        .from(sourceDocuments)
        .where(eq(sourceDocuments.id, input.sourceDocumentId))
        .limit(1);
      if (!current[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "资料不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        current[0].projectId,
        "edit"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const result = tx
          .update(sourceDocuments)
          .set({
            title: input.title,
            summary: input.summary,
            occurredAt: input.occurredAt,
            version: sql`${sourceDocuments.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(sourceDocuments.id, input.sourceDocumentId),
              eq(sourceDocuments.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "资料已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "source_document",
          entityId: current[0].id,
          action: "source.updated",
          eventType: "source",
          title: `更新资料：${input.title}`,
          occurredAt: input.occurredAt,
          uniqueKey: `source:${current[0].id}:v${current[0].version + 1}`,
          beforeJson: { title: current[0].title, summary: current[0].summary },
          afterJson: { title: input.title, summary: input.summary },
        });
        return { ...current[0], ...input, version: current[0].version + 1 };
      });
    }),

  archiveSource: protectedQuery
    .input(
      z.object({
        sourceDocumentId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const current = await database()
        .select()
        .from(sourceDocuments)
        .where(eq(sourceDocuments.id, input.sourceDocumentId))
        .limit(1);
      if (!current[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "资料不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        current[0].projectId,
        "edit"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const result = tx
          .update(sourceDocuments)
          .set({
            archivedAt: new Date(),
            version: sql`${sourceDocuments.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(sourceDocuments.id, input.sourceDocumentId),
              eq(sourceDocuments.version, input.expectedVersion),
              sql`${sourceDocuments.archivedAt} IS NULL`
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "资料状态已变化" });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "source_document",
          entityId: current[0].id,
          action: "source.archived",
          eventType: "source",
          title: `归档资料：${current[0].title}`,
          uniqueKey: `source:${current[0].id}:archived`,
          beforeJson: { archivedAt: null },
          afterJson: { archivedAt: new Date().toISOString() },
        });
        return { ok: true };
      });
    }),

  storageUsage: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const result = await database()
        .select({
          bytes: sql<number>`coalesce(sum(${sourceDocuments.fileSize}),0)`,
          count: sql<number>`count(${sourceDocuments.id})`,
        })
        .from(sourceDocuments);
      return {
        usedBytes: result[0]?.bytes ?? 0,
        fileCount: result[0]?.count ?? 0,
        quotaBytes: 200 * 1024 * 1024,
      };
    }),
});
