import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  decisions,
  deliveryArtifacts,
  deliveryTestRecords,
  deliveryVersions,
  deploymentRecords,
  projectEvents,
  projectProgressUpdates,
  projectAiCandidates,
  requirements,
  sourceDocuments,
  users,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import {
  assertProjectSpaceEnabled,
  assertProjectMemoryWriteEnabled,
  assertProjectTimelineDigestEnabled,
} from "../services/featureFlags";
import {
  database,
  activityBatchKey,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";
import { buildProgressTimeline } from "../services/projectTimelineDigest";
import { projectMemoryAiProcedures } from "./projectMemoryAiProcedures";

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
  activityId: z.string().uuid().optional(),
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

function publicEvent<
  T extends { actionType: string | null; summary: string | null },
>(item: T, canReadRaw: boolean): T {
  // Older AI events copied evidence quotes into summaries. Filter on read, too,
  // so existing data remains safe without rewriting historical event records.
  return !canReadRaw &&
    /\.ai_(candidate_accepted|evidence_attached)$/.test(item.actionType ?? "")
    ? { ...item, summary: "AI建议已审核，原文证据仅向有权限的项目成员开放。" }
    : item;
}

export const projectMemoryRouter = createRouter({
  ...projectMemoryAiProcedures,
  progressTimeline: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        categories: z
          .array(z.enum(["source", "requirement", "decision", "task", "delivery", "project_state"]))
          .max(6)
          .optional(),
        cursor: z
          .object({
            occurredAt: z.coerce.date(),
            eventId: z.number().int().positive(),
          })
          .optional(),
        limit: z.number().int().min(1).max(50).default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      assertProjectTimelineDigestEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const filters = [eq(projectEvents.projectId, input.projectId)];
      if (input.categories?.length) {
        const taskEvent = sql`(${projectEvents.eventType} = 'task' OR ${projectEvents.targetType} IN ('project_plan_item', 'project_task', 'project_phase') OR substr(${projectEvents.actionType}, 1, 13) = 'project_plan.')`;
        const deliveryEvent = sql`(${projectEvents.eventType} = 'delivery' OR ${projectEvents.targetType} = 'delivery_version')`;
        filters.push(or(...input.categories.map(category => category === "task"
          ? taskEvent
          : category === "delivery" ? deliveryEvent : category === "project_state"
            ? sql`${projectEvents.eventType} = 'project_state' AND NOT coalesce(${taskEvent}, 0) AND NOT coalesce(${deliveryEvent}, 0)`
            : eq(projectEvents.eventType, category)))!);
      }
      if (input.cursor) {
        filters.push(
          or(
            lt(projectEvents.occurredAt, input.cursor.occurredAt),
            and(
              eq(projectEvents.occurredAt, input.cursor.occurredAt),
              lt(projectEvents.id, input.cursor.eventId)
            )
          )!
        );
      }
      const raw = await database()
        .select({
          id: projectEvents.id,
          eventType: projectEvents.eventType,
          title: projectEvents.title,
          summary: projectEvents.summary,
          occurredAt: projectEvents.occurredAt,
          targetType: projectEvents.targetType,
          targetId: projectEvents.targetId,
          uniqueKey: projectEvents.uniqueKey,
          createdBy: projectEvents.createdBy,
          actorName: users.displayName,
          actorUsername: users.username,
          actionType: projectEvents.actionType,
          importance: projectEvents.importance,
          batchKey: projectEvents.batchKey,
          metadataJson: projectEvents.metadataJson,
        })
        .from(projectEvents)
        .leftJoin(users, eq(users.id, projectEvents.createdBy))
        .where(and(...filters))
        .orderBy(desc(projectEvents.occurredAt), desc(projectEvents.id))
        .limit(Math.min(input.limit * 50 + 1, 1001));

      const acceptedCandidateIds = raw.slice(0, 1000).flatMap(item => {
        const match = item.uniqueKey.match(/^project-ai-candidate:(\d+):accepted$/);
        return match && !item.metadataJson?.sourceDocumentId ? [Number(match[1])] : [];
      });
      const legacySources = acceptedCandidateIds.length ? await database().select({ id: projectAiCandidates.id, sourceDocumentId: projectAiCandidates.sourceDocumentId }).from(projectAiCandidates).where(and(eq(projectAiCandidates.projectId, input.projectId), eq(projectAiCandidates.status, "accepted"), inArray(projectAiCandidates.id, acceptedCandidateIds))) : [];
      const sourceByCandidate = new Map(legacySources.map(item => [item.id, item.sourceDocumentId]));
      const rows = raw.slice(0, 1000).map(item => ({
        ...publicEvent(item, access.canReadRaw),
        metadataJson: item.metadataJson?.sourceDocumentId ? item.metadataJson : { ...item.metadataJson, sourceDocumentId: sourceByCandidate.get(Number(item.uniqueKey.match(/^project-ai-candidate:(\d+):accepted$/)?.[1])) },
        actorName: item.actorName ?? item.actorUsername,
      }));
      const requirementIds = [
        ...new Set(
          rows
            .filter(item => item.targetType === "requirement" && item.targetId)
            .map(item => item.targetId!)
        ),
      ];
      const decisionIds = [
        ...new Set(
          rows
            .filter(item => item.targetType === "decision" && item.targetId)
            .map(item => item.targetId!)
        ),
      ];
      const sourceIds = [
        ...new Set(
          rows.flatMap(item => {
            const metadataSource = item.metadataJson?.sourceDocumentId;
            if (typeof metadataSource === "number" && metadataSource > 0) return [metadataSource];
            if (item.targetType === "source_document" && item.targetId)
              return [item.targetId];
            const match = item.uniqueKey.match(/:source:(\d+)/);
            return match ? [Number(match[1])] : [];
          })
        ),
      ];
      const [reqRows, decRows, sourceRows, summaryRows] = await Promise.all([
        requirementIds.length
          ? database()
              .select({
                type: sql<string>`'requirement'`,
                id: requirements.id,
                code: requirements.code,
                title: requirements.title,
                status: requirements.status,
              })
              .from(requirements)
              .where(inArray(requirements.id, requirementIds))
          : [],
        decisionIds.length
          ? database()
              .select({
                type: sql<string>`'decision'`,
                id: decisions.id,
                code: decisions.code,
                title: decisions.title,
                status: decisions.status,
              })
              .from(decisions)
              .where(inArray(decisions.id, decisionIds))
          : [],
        sourceIds.length
          ? database()
              .select({ id: sourceDocuments.id, title: sourceDocuments.title })
              .from(sourceDocuments)
              .where(and(eq(sourceDocuments.projectId, input.projectId), inArray(sourceDocuments.id, sourceIds)))
          : [],
        Promise.all([
          database()
            .select({ value: sql<number>`count(*)` })
            .from(requirements)
            .where(
              and(
                eq(requirements.projectId, input.projectId),
                eq(requirements.status, "proposed")
              )
            ),
          database()
            .select({ value: sql<number>`count(*)` })
            .from(decisions)
            .where(
              and(
                eq(decisions.projectId, input.projectId),
                eq(decisions.status, "proposed")
              )
            ),
          database()
            .select({ value: sql<number>`count(*)` })
            .from(sourceDocuments)
            .where(
              and(
                eq(sourceDocuments.projectId, input.projectId),
                sql`${sourceDocuments.archivedAt} IS NULL`
              )
            ),
        ]),
      ]);
      const deliveryChildIds = rows.filter(row => ["delivery_artifact", "test_record", "deployment_record"].includes(row.targetType ?? "")).map(row => row.targetId!).filter(Boolean);
      const deliveryParents = deliveryChildIds.length ? (await Promise.all([
        database().select({ type: sql<string>`'delivery_artifact'`, id: deliveryArtifacts.id, parentId: deliveryArtifacts.deliveryVersionId }).from(deliveryArtifacts).innerJoin(deliveryVersions, eq(deliveryVersions.id, deliveryArtifacts.deliveryVersionId)).where(and(eq(deliveryVersions.projectId, input.projectId), inArray(deliveryArtifacts.id, deliveryChildIds))),
        database().select({ type: sql<string>`'test_record'`, id: deliveryTestRecords.id, parentId: deliveryTestRecords.deliveryVersionId }).from(deliveryTestRecords).innerJoin(deliveryVersions, eq(deliveryVersions.id, deliveryTestRecords.deliveryVersionId)).where(and(eq(deliveryVersions.projectId, input.projectId), inArray(deliveryTestRecords.id, deliveryChildIds))),
        database().select({ type: sql<string>`'deployment_record'`, id: deploymentRecords.id, parentId: deploymentRecords.deliveryVersionId }).from(deploymentRecords).innerJoin(deliveryVersions, eq(deliveryVersions.id, deploymentRecords.deliveryVersionId)).where(and(eq(deliveryVersions.projectId, input.projectId), inArray(deploymentRecords.id, deliveryChildIds))),
      ])).flat().map(row => ({ type: row.type, id: row.id, parent: { type: "delivery_version" as const, id: row.parentId } })) : [];
      const groups = buildProgressTimeline(
        rows,
        [...reqRows, ...decRows, ...deliveryParents],
        sourceRows
      );
      const items = groups.slice(0, input.limit);
      const last = items.at(-1);
      return {
        items,
        summary: {
          pendingRequirements: summaryRows[0][0]?.value ?? 0,
          pendingDecisions: summaryRows[1][0]?.value ?? 0,
          sourceCount: summaryRows[2][0]?.value ?? 0,
          latestProgressAt: groups[0]?.occurredAt,
        },
        nextCursor:
          groups.length > input.limit && last ? last.cursor : undefined,
      };
    }),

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
      const access = await requireProjectAccess(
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
      const items = rows
        .slice(0, input.limit)
        .map(item => publicEvent(item, access.canReadRaw));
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
          batchKey: activityBatchKey(
            input.projectId,
            ctx.user.id,
            input.activityId
          ),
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
          batchKey: activityBatchKey(
            input.projectId,
            ctx.user.id,
            input.activityId
          ),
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

  listProgressUpdates: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectSpaceEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      return database()
        .select()
        .from(projectProgressUpdates)
        .where(eq(projectProgressUpdates.projectId, input.projectId))
        .orderBy(
          desc(projectProgressUpdates.occurredAt),
          desc(projectProgressUpdates.id)
        );
    }),

  createProgressUpdate: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200),
        completedItems: z.string().trim().max(5000).nullable().optional(),
        inProgressItems: z.string().trim().max(5000).nullable().optional(),
        blockers: z.string().trim().max(5000).nullable().optional(),
        nextSteps: z.string().trim().max(5000).nullable().optional(),
        occurredAt: z.coerce.date(),
        sourceDocumentId: z.number().int().positive().nullable().optional(),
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
      if (input.sourceDocumentId) {
        const source = await database()
          .select({ id: sourceDocuments.id })
          .from(sourceDocuments)
          .where(
            and(
              eq(sourceDocuments.id, input.sourceDocumentId),
              eq(sourceDocuments.projectId, input.projectId)
            )
          )
          .limit(1);
        if (!source[0])
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "来源资料不属于当前项目",
          });
      }
      return database().transaction(tx => {
        const created = tx
          .insert(projectProgressUpdates)
          .values({
            projectId: input.projectId,
            title: input.title,
            completedItems: input.completedItems ?? null,
            inProgressItems: input.inProgressItems ?? null,
            blockers: input.blockers ?? null,
            nextSteps: input.nextSteps ?? null,
            occurredAt: input.occurredAt,
            sourceDocumentId: input.sourceDocumentId ?? null,
            origin: "manual",
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "project_progress",
          entityId: created.id,
          action: "project_progress.created",
          eventType: "project_state",
          title: `记录项目进展：${created.title}`,
          summary: [
            created.completedItems,
            created.inProgressItems,
            created.blockers,
            created.nextSteps,
          ]
            .filter(Boolean)
            .join("；"),
          occurredAt: created.occurredAt,
          uniqueKey: `project_progress:${created.id}:v0`,
          afterJson: {
            title: created.title,
            sourceDocumentId: created.sourceDocumentId,
          },
        });
        return created;
      });
    }),

  updateProgressUpdate: protectedQuery
    .input(
      z.object({
        progressId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200),
        completedItems: z.string().trim().max(5000).nullable().optional(),
        inProgressItems: z.string().trim().max(5000).nullable().optional(),
        blockers: z.string().trim().max(5000).nullable().optional(),
        nextSteps: z.string().trim().max(5000).nullable().optional(),
        occurredAt: z.coerce.date(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const current = await database()
        .select()
        .from(projectProgressUpdates)
        .where(eq(projectProgressUpdates.id, input.progressId))
        .limit(1)
        .then(rows => rows[0]);
      if (!current)
        throw new TRPCError({ code: "NOT_FOUND", message: "项目进展不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        current.projectId,
        "edit"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const result = tx
          .update(projectProgressUpdates)
          .set({
            title: input.title,
            completedItems: input.completedItems ?? null,
            inProgressItems: input.inProgressItems ?? null,
            blockers: input.blockers ?? null,
            nextSteps: input.nextSteps ?? null,
            occurredAt: input.occurredAt,
            version: sql`${projectProgressUpdates.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(projectProgressUpdates.id, current.id),
              eq(projectProgressUpdates.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "项目进展已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "project_progress",
          entityId: current.id,
          action: "project_progress.updated",
          eventType: "project_state",
          title: `更新项目进展：${input.title}`,
          occurredAt: input.occurredAt,
          uniqueKey: `project_progress:${current.id}:v${current.version + 1}`,
          beforeJson: { title: current.title },
          afterJson: { title: input.title },
        });
        return { ...current, ...input, version: current.version + 1 };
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
