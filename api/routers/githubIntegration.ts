import {
  confirmGithubEventLink,
  unbindGithubBinding,
  getManagedGithubBinding,
  listGithubBindings,
  listGithubUnmatched,
  syncGithubBinding,
} from "../application/project/libraryGithubSync";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { integrationSyncState, projectRepositories } from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import { inspectGitHubRepository } from "../integrations/github";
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

export const githubIntegrationRouter = createRouter({
  listRepositories: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      return listGithubBindings(projectActor(ctx.user), input.projectId);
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
      const loaded = getManagedGithubBinding(
        projectActor(ctx.user),
        input.repositoryId
      );
      const inspected = await inspectGitHubRepository(
        loaded.repository.owner,
        loaded.repository.name
      );
      const current = getManagedGithubBinding(
        projectActor(ctx.user),
        input.repositoryId
      );
      if (current.repository.version !== loaded.repository.version)
        throw new TRPCError({
          code: "CONFLICT",
          message: "仓库状态已变化，请重新检查连接",
        });
      return { ok: true, repository: inspected };
    }),

  syncNow: protectedQuery
    .input(z.object({ repositoryId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      return syncGithubBinding(projectActor(ctx.user), input.repositoryId);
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
      return listGithubUnmatched(
        projectActor(ctx.user),
        input.projectId,
        input.limit,
        input.repositoryId
      );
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
      return confirmGithubEventLink(projectActor(ctx.user), input);
    }),

  unbindRepository: protectedQuery
    .input(z.object({ repositoryId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertProjectGithubSyncEnabled();
      return unbindGithubBinding(projectActor(ctx.user), input.repositoryId);
    }),
});
