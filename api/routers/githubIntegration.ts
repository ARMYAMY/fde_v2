import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  deliveryVersions,
  externalEvents,
  githubEventLinks,
  integrationSyncState,
  projectPlanItems,
  projectRepositories,
  requirements,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import {
  collectGitHubEvents,
  inspectGitHubRepository,
} from "../integrations/github";
import { assertProjectGithubSyncEnabled } from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const RepoPart = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/, "GitHub仓库名称格式不正确");
const TargetType = z.enum(["requirement", "task", "delivery_version"]);

async function loadRepository(
  user: { id: number; role: string },
  repositoryId: number,
  mode: "read" | "manage"
) {
  const repository = await database()
    .select()
    .from(projectRepositories)
    .where(eq(projectRepositories.id, repositoryId))
    .limit(1)
    .then(rows => rows[0]);
  if (!repository)
    throw new TRPCError({ code: "NOT_FOUND", message: "GitHub仓库绑定不存在" });
  const access = await requireProjectAccess(
    projectActor(user),
    repository.projectId,
    mode
  );
  return { repository, access };
}

async function validateLinkTarget(
  projectId: number,
  targetType: z.infer<typeof TargetType>,
  targetId: number
) {
  const table =
    targetType === "requirement"
      ? requirements
      : targetType === "task"
        ? projectPlanItems
        : deliveryVersions;
  const found = await database()
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, targetId), eq(table.projectId, projectId)))
    .limit(1)
    .then(rows => rows[0]);
  if (!found)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "关联目标不存在或不属于当前项目",
    });
}

export const githubIntegrationRouter = createRouter({
  listRepositories: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const repositories = await database()
        .select()
        .from(projectRepositories)
        .where(eq(projectRepositories.projectId, input.projectId))
        .orderBy(desc(projectRepositories.id));
      const states = await database().select().from(integrationSyncState);
      return repositories.map(repository => ({
        ...repository,
        syncState:
          states.find(state => state.repositoryId === repository.id) ?? null,
      }));
    }),

  bindRepository: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        owner: RepoPart,
        name: RepoPart,
        defaultBranch: z.string().trim().min(1).max(200).optional(),
        directoryFilter: z.string().trim().max(500).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "manage"
      );
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      const existing = await database()
        .select()
        .from(projectRepositories)
        .where(
          and(
            eq(projectRepositories.projectId, input.projectId),
            eq(projectRepositories.provider, "github"),
            eq(projectRepositories.owner, input.owner),
            eq(projectRepositories.name, input.name)
          )
        )
        .limit(1)
        .then(rows => rows[0]);
      if (existing)
        throw new TRPCError({
          code: "CONFLICT",
          message: "该仓库已绑定到当前项目",
        });
      const inspected = await inspectGitHubRepository(input.owner, input.name);
      return database().transaction(tx => {
        const created = tx
          .insert(projectRepositories)
          .values({
            projectId: input.projectId,
            owner: input.owner,
            name: input.name,
            defaultBranch: input.defaultBranch || inspected.defaultBranch,
            directoryFilter: input.directoryFilter ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        tx.insert(integrationSyncState)
          .values({ repositoryId: created.id })
          .run();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "project_repository",
          entityId: created.id,
          action: "github.repository_bound",
          eventType: "delivery",
          importance: "normal",
          title: `绑定GitHub仓库：${input.owner}/${input.name}`,
          summary: `默认分支：${created.defaultBranch}`,
          uniqueKey: `github-repository:${created.id}:bound`,
        });
        return { ...created, inspected };
      });
    }),

  testConnection: protectedQuery
    .input(z.object({ repositoryId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      const loaded = await loadRepository(
        ctx.user,
        input.repositoryId,
        "manage"
      );
      const inspected = await inspectGitHubRepository(
        loaded.repository.owner,
        loaded.repository.name
      );
      return { ok: true, repository: inspected };
    }),

  syncNow: protectedQuery
    .input(z.object({ repositoryId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      const loaded = await loadRepository(
        ctx.user,
        input.repositoryId,
        "manage"
      );
      if (loaded.repository.status !== "active")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "该仓库绑定已停用",
        });
      const syncState = await database()
        .select()
        .from(integrationSyncState)
        .where(eq(integrationSyncState.repositoryId, input.repositoryId))
        .limit(1)
        .then(rows => rows[0]);
      if (syncState?.status === "running")
        throw new TRPCError({
          code: "CONFLICT",
          message: "当前仓库正在同步",
        });
      const startedAt = new Date();
      const claimed = await database()
        .update(integrationSyncState)
        .set({
          status: "running",
          lastError: null,
          lastStartedAt: startedAt,
          version: sql`${integrationSyncState.version} + 1`,
        })
        .where(
          and(
            eq(integrationSyncState.repositoryId, input.repositoryId),
            sql`${integrationSyncState.status} <> 'running'`
          )
        );
      if (claimed.changes !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "当前仓库正在同步，请稍后刷新",
        });
      try {
        const events = await collectGitHubEvents({
          owner: loaded.repository.owner,
          name: loaded.repository.name,
          defaultBranch: loaded.repository.defaultBranch,
          since: syncState?.lastCompletedAt ?? loaded.repository.lastSyncedAt,
        });
        const completedAt = new Date();
        return database().transaction(tx => {
          for (const event of events)
            tx.insert(externalEvents)
              .values({
                projectId: loaded.repository.projectId,
                repositoryId: loaded.repository.id,
                externalId: event.externalId,
                eventType: event.eventType,
                title: event.title,
                url: event.url,
                author: event.author,
                sha: event.sha,
                occurredAt: event.occurredAt,
                payloadJson: event.payload,
              })
              .onConflictDoUpdate({
                target: [
                  externalEvents.repositoryId,
                  externalEvents.externalId,
                ],
                set: {
                  title: event.title,
                  url: event.url,
                  author: event.author,
                  sha: event.sha,
                  ...(event.eventType === "tag"
                    ? {}
                    : { occurredAt: event.occurredAt }),
                  payloadJson: event.payload,
                },
              })
              .run();
          tx.update(projectRepositories)
            .set({
              lastSyncedAt: completedAt,
              lastError: null,
              version: sql`${projectRepositories.version} + 1`,
              updatedAt: completedAt,
            })
            .where(eq(projectRepositories.id, loaded.repository.id))
            .run();
          tx.update(integrationSyncState)
            .set({
              status: "idle",
              lastError: null,
              lastCompletedAt: completedAt,
              cursor: completedAt.toISOString(),
              version: sql`${integrationSyncState.version} + 1`,
            })
            .where(eq(integrationSyncState.repositoryId, loaded.repository.id))
            .run();
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "project_repository",
            entityId: loaded.repository.id,
            action: "github.repository_synced",
            eventType: "delivery",
            importance: "detail",
            title: `同步GitHub仓库：${loaded.repository.owner}/${loaded.repository.name}`,
            summary: `本次获取${events.length}条代码记录`,
            uniqueKey: `github-repository:${loaded.repository.id}:sync:${completedAt.getTime()}`,
            auditSource: "github_sync",
          });
          return { ok: true, eventCount: events.length, completedAt };
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message.slice(0, 500)
            : "GitHub同步失败";
        await database()
          .update(integrationSyncState)
          .set({
            status: "failed",
            lastError: message,
            version: sql`${integrationSyncState.version} + 1`,
          })
          .where(eq(integrationSyncState.repositoryId, loaded.repository.id));
        await database()
          .update(projectRepositories)
          .set({ lastError: message, updatedAt: new Date() })
          .where(eq(projectRepositories.id, loaded.repository.id));
        throw new TRPCError({ code: "BAD_GATEWAY", message });
      }
    }),

  listUnmatchedEvents: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        repositoryId: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      return database()
        .select()
        .from(externalEvents)
        .where(
          and(
            eq(externalEvents.projectId, input.projectId),
            eq(externalEvents.linkStatus, "unmatched"),
            ...(input.repositoryId
              ? [eq(externalEvents.repositoryId, input.repositoryId)]
              : [])
          )
        )
        .orderBy(desc(externalEvents.occurredAt), desc(externalEvents.id))
        .limit(input.limit);
    }),

  confirmEventLink: protectedQuery
    .input(
      z.object({
        externalEventId: z.number().int().positive(),
        targetType: TargetType,
        targetId: z.number().int().positive(),
        relationType: z.enum(["implements", "delivers", "references"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      const event = await database()
        .select()
        .from(externalEvents)
        .where(eq(externalEvents.id, input.externalEventId))
        .limit(1)
        .then(rows => rows[0]);
      if (!event)
        throw new TRPCError({ code: "NOT_FOUND", message: "代码记录不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        event.projectId,
        "manage"
      );
      await validateLinkTarget(
        event.projectId,
        input.targetType,
        input.targetId
      );
      return database().transaction(tx => {
        tx.insert(githubEventLinks)
          .values({
            projectId: event.projectId,
            externalEventId: event.id,
            targetType: input.targetType,
            targetId: input.targetId,
            relationType: input.relationType,
            createdBy: ctx.user.id,
          })
          .onConflictDoNothing()
          .run();
        tx.update(externalEvents)
          .set({ linkStatus: "matched" })
          .where(eq(externalEvents.id, event.id))
          .run();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "external_event",
          entityId: event.id,
          action: "github.event_linked",
          eventType: "delivery",
          importance: "detail",
          title: `关联代码记录：${event.title}`,
          uniqueKey: `github-event:${event.id}:${input.targetType}:${input.targetId}`,
          auditSource: "github_sync",
        });
        return { ok: true };
      });
    }),

  unbindRepository: protectedQuery
    .input(z.object({ repositoryId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      const loaded = await loadRepository(
        ctx.user,
        input.repositoryId,
        "manage"
      );
      if (loaded.repository.status === "archived") return { ok: true };
      return database().transaction(tx => {
        tx.update(projectRepositories)
          .set({
            status: "archived",
            version: sql`${projectRepositories.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(projectRepositories.id, loaded.repository.id))
          .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "project_repository",
          entityId: loaded.repository.id,
          action: "github.repository_unbound",
          eventType: "delivery",
          importance: "normal",
          title: `停用GitHub仓库：${loaded.repository.owner}/${loaded.repository.name}`,
          uniqueKey: `github-repository:${loaded.repository.id}:unbound`,
        });
        return { ok: true };
      });
    }),
});
