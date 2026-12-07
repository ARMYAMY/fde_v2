import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, getTableColumns, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  deliveryArtifacts,
  deliveryDecisionLinks,
  deploymentRecords,
  deliveryRequirementLinks,
  deliveryTaskLinks,
  deliveryTestRecords,
  deliveryVersions,
  decisions,
  externalEvents,
  githubEventLinks,
  projectPlanItems,
  projectTaskRequirementLinks,
  requirements,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import { assertProjectDeliveryEnabled } from "../services/featureFlags";
import {
  database,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";
import { listProjectMembers } from "../repositories/projectRepository";

const Status = z.enum([
  "draft",
  "testing",
  "released",
  "accepted",
  "deprecated",
]);
const ArtifactType = z.enum([
  "demo",
  "document",
  "prompt",
  "repository",
  "deployment",
  "script",
  "other",
]);

async function loadVersion(
  user: { id: number; role: string },
  id: number,
  mode: "read" | "edit" | "manage"
) {
  const current = await database()
    .select()
    .from(deliveryVersions)
    .where(eq(deliveryVersions.id, id))
    .limit(1)
    .then(rows => rows[0]);
  if (!current)
    throw new TRPCError({ code: "NOT_FOUND", message: "交付版本不存在" });
  const access = await requireProjectAccess(
    projectActor(user),
    current.projectId,
    mode
  );
  return { current, access };
}

function assertProjectVersion(actual: number, expected: number) {
  if (actual !== expected)
    throw new TRPCError({
      code: "CONFLICT",
      message: "项目已更新，请刷新后重试",
    });
}

async function assertDeliveryOwner(projectId: number, userId?: number | null) {
  if (!userId) return;
  const members = await listProjectMembers(projectId);
  if (!members.some(member => member.userId === userId))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "交付负责人必须是当前项目成员",
    });
}

export const deliveryRouter = createRouter({
  listVersions: protectedQuery
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const versions = await database()
        .select()
        .from(deliveryVersions)
        .where(eq(deliveryVersions.projectId, input.projectId))
        .orderBy(desc(deliveryVersions.id));
      if (!versions.length) return [];
      const ids = versions.map(item => item.id);
      const [artifacts, tests, deployments, links] = await Promise.all([
        database()
          .select()
          .from(deliveryArtifacts)
          .where(inArray(deliveryArtifacts.deliveryVersionId, ids))
          .orderBy(asc(deliveryArtifacts.id)),
        database()
          .select()
          .from(deliveryTestRecords)
          .where(inArray(deliveryTestRecords.deliveryVersionId, ids))
          .orderBy(asc(deliveryTestRecords.id)),
        database()
          .select()
          .from(deploymentRecords)
          .where(inArray(deploymentRecords.deliveryVersionId, ids))
          .orderBy(desc(deploymentRecords.deployedAt)),
        database()
          .select({ ...getTableColumns(deliveryRequirementLinks), deletedAt: requirements.deletedAt })
          .from(deliveryRequirementLinks)
          .innerJoin(requirements, eq(requirements.id, deliveryRequirementLinks.requirementId))
          .where(
            and(
              eq(deliveryRequirementLinks.projectId, input.projectId),
              inArray(deliveryRequirementLinks.deliveryVersionId, ids)
            )
          ),
      ]);
      return versions.map(version => ({
        ...version,
        artifacts: artifacts.filter(
          item => item.deliveryVersionId === version.id
        ),
        tests: tests.filter(item => item.deliveryVersionId === version.id),
        deployments: deployments.filter(
          item => item.deliveryVersionId === version.id
        ),
        requirementLinks: links.filter(
          item => item.deliveryVersionId === version.id
        ),
        warnings: [
          ...(links.some(link => link.deliveryVersionId === version.id && (!link.deletedAt || ["accepted", "deprecated"].includes(version.status)))
            ? []
            : ["未关联需求"]),
          ...(artifacts.some(item => item.deliveryVersionId === version.id)
            ? []
            : ["缺少交付物"]),
          ...(tests.some(item => item.deliveryVersionId === version.id)
            ? []
            : ["缺少测试记录"]),
          ...(deployments.some(
            item =>
              item.deliveryVersionId === version.id &&
              item.status === "deployed"
          )
            ? []
            : ["缺少有效部署记录"]),
        ],
      }));
    }),

  getVersion: protectedQuery
    .input(z.object({ deliveryVersionId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const { current } = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "read"
      );
      const [artifacts, tests, deployments, links] = await Promise.all([
        database()
          .select()
          .from(deliveryArtifacts)
          .where(eq(deliveryArtifacts.deliveryVersionId, current.id))
          .orderBy(asc(deliveryArtifacts.id)),
        database()
          .select()
          .from(deliveryTestRecords)
          .where(eq(deliveryTestRecords.deliveryVersionId, current.id))
          .orderBy(asc(deliveryTestRecords.id)),
        database()
          .select()
          .from(deploymentRecords)
          .where(eq(deploymentRecords.deliveryVersionId, current.id))
          .orderBy(desc(deploymentRecords.deployedAt)),
        database()
          .select()
          .from(deliveryRequirementLinks)
          .where(eq(deliveryRequirementLinks.deliveryVersionId, current.id)),
      ]);
      const reqIds = links.map(item => item.requirementId);
      const linkedRequirements = reqIds.length
        ? await database()
            .select()
            .from(requirements)
            .where(inArray(requirements.id, reqIds))
        : [];
      return {
        ...current,
        artifacts,
        tests,
        deployments,
        links,
        requirements: linkedRequirements,
      };
    }),

  createVersion: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        versionNo: z.string().trim().min(1).max(50),
        name: z.string().trim().min(1).max(200),
        scope: z.string().trim().min(1).max(5000),
        ownerUserId: z.number().int().positive().nullable().optional(),
        plannedReleaseDate: z.string().trim().max(20).nullable().optional(),
        requirementIds: z
          .array(z.number().int().positive())
          .max(100)
          .default([]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "edit"
      );
      assertProjectVersion(
        access.project.version,
        input.expectedProjectVersion
      );
      await assertDeliveryOwner(input.projectId, input.ownerUserId);
      const requirementIds = [...new Set(input.requirementIds)];
      if (requirementIds.length) {
        const found = await database()
          .select({ id: requirements.id, status: requirements.status })
          .from(requirements)
          .where(
            and(
              isNull(requirements.deletedAt),
              eq(requirements.projectId, input.projectId),
              inArray(requirements.id, requirementIds)
            )
          );
        if (found.length !== requirementIds.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分需求不存在或不属于当前项目",
          });
        if (found.some(item => item.status === "rejected"))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "已拒绝需求不能关联交付版本",
          });
      }
      return database().transaction(tx => {
        const created = tx
          .insert(deliveryVersions)
          .values({
            projectId: input.projectId,
            versionNo: input.versionNo,
            name: input.name,
            scope: input.scope,
            ownerUserId: input.ownerUserId ?? null,
            plannedReleaseDate: input.plannedReleaseDate ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        for (const requirementId of requirementIds)
          tx.insert(deliveryRequirementLinks)
            .values({
              projectId: input.projectId,
              deliveryVersionId: created.id,
              requirementId,
              createdBy: ctx.user.id,
            })
            .onConflictDoNothing()
            .run();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "delivery_version",
          entityId: created.id,
          action: "delivery.created",
          eventType: "delivery",
          title: `创建交付草稿：${created.versionNo} ${created.name}`,
          summary: created.scope,
          uniqueKey: `delivery:${created.id}:v0`,
          afterJson: { versionNo: created.versionNo, name: created.name },
        });
        return created;
      });
    }),

  updateVersion: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        versionNo: z.string().trim().min(1).max(50).optional(),
        name: z.string().trim().min(1).max(200).optional(),
        scope: z.string().trim().min(1).max(5000).optional(),
        ownerUserId: z.number().int().positive().nullable().optional(),
        plannedReleaseDate: z.string().trim().max(20).nullable().optional(),
        deploymentEnvironment: z
          .string()
          .trim()
          .max(2000)
          .nullable()
          .optional(),
        knownIssues: z.string().trim().max(5000).nullable().optional(),
        customerFeedback: z.string().trim().max(5000).nullable().optional(),
        acceptanceConclusion: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      if (["accepted", "deprecated"].includes(loaded.current.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "已验收或废弃版本不可直接修改",
        });
      await assertDeliveryOwner(loaded.current.projectId, input.ownerUserId);
      const {
        deliveryVersionId,
        expectedVersion,
        expectedProjectVersion,
        ...changes
      } = input;
      // 已在上方 assertDeliveryVersion/assertProjectVersion 中校验消费，不再写入
      void deliveryVersionId; void expectedVersion; void expectedProjectVersion;
      return database().transaction(tx => {
        const result = tx
          .update(deliveryVersions)
          .set({
            ...changes,
            version: sql`${deliveryVersions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(deliveryVersions.id, deliveryVersionId),
              eq(deliveryVersions.version, expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "交付版本已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "delivery_version",
          entityId: deliveryVersionId,
          action: "delivery.updated",
          eventType: "delivery",
          title: `更新交付版本：${changes.versionNo ?? loaded.current.versionNo} ${changes.name ?? loaded.current.name}`,
          uniqueKey: `delivery:${deliveryVersionId}:v${expectedVersion + 1}`,
          beforeJson: { name: loaded.current.name },
          afterJson: changes,
        });
        return { ok: true };
      });
    }),

  setRequirements: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        requirementIds: z.array(z.number().int().positive()).max(100),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      const requirementIds = [...new Set(input.requirementIds)];
      if (requirementIds.length) {
        const found = await database()
          .select({ id: requirements.id, status: requirements.status })
          .from(requirements)
          .where(
            and(
              isNull(requirements.deletedAt),
              eq(requirements.projectId, loaded.current.projectId),
              inArray(requirements.id, requirementIds)
            )
          );
        if (found.length !== requirementIds.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "部分需求不存在或不属于当前项目",
          });
        if (found.some(item => item.status === "rejected"))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "已拒绝需求不能关联交付版本",
          });
      }
      return database().transaction(tx => {
        const updated = tx
          .update(deliveryVersions)
          .set({
            version: sql`${deliveryVersions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(deliveryVersions.id, loaded.current.id),
              eq(deliveryVersions.version, input.expectedVersion)
            )
          )
          .run();
        if (updated.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "交付版本已被其他人更新",
          });
        // A historical delivery keeps its references to withdrawn requirements.
        const activeIds = tx.select({ id: requirements.id }).from(requirements)
          .where(and(eq(requirements.projectId, loaded.current.projectId), isNull(requirements.deletedAt)));
        tx.delete(deliveryRequirementLinks).where(and(
          eq(deliveryRequirementLinks.deliveryVersionId, loaded.current.id),
          inArray(deliveryRequirementLinks.requirementId, activeIds)
        ))
          .run();
        for (const requirementId of requirementIds)
          tx.insert(deliveryRequirementLinks)
            .values({
              projectId: loaded.current.projectId,
              deliveryVersionId: loaded.current.id,
              requirementId,
              createdBy: ctx.user.id,
            })
            .run();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "delivery_version",
          entityId: loaded.current.id,
          action: "delivery.requirements_updated",
          eventType: "delivery",
          importance: "normal",
          title: `更新交付需求：${loaded.current.versionNo}`,
          summary: `已关联${requirementIds.length}条需求`,
          uniqueKey: `delivery:${loaded.current.id}:requirements:v${input.expectedVersion + 1}`,
          afterJson: { requirementIds },
        });
        return { ok: true };
      });
    }),

  addArtifact: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        artifactType: ArtifactType,
        name: z.string().trim().min(1).max(200),
        externalUrl: z.string().url().max(2000).nullable().optional(),
        description: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      return database().transaction(tx => {
        const created = tx
          .insert(deliveryArtifacts)
          .values({
            deliveryVersionId: input.deliveryVersionId,
            artifactType: input.artifactType,
            name: input.name,
            externalUrl: input.externalUrl ?? null,
            description: input.description ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "delivery_artifact",
          entityId: created.id,
          action: "delivery.artifact_created",
          eventType: "delivery",
          importance: "detail",
          title: `添加交付物：${created.name}`,
          uniqueKey: `delivery-artifact:${created.id}:v0`,
        });
        return created;
      });
    }),

  updateArtifact: protectedQuery
    .input(
      z.object({
        artifactId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        artifactType: ArtifactType,
        name: z.string().trim().min(1).max(200),
        externalUrl: z.string().url().max(2000).nullable().optional(),
        description: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const artifact = await database()
        .select()
        .from(deliveryArtifacts)
        .where(eq(deliveryArtifacts.id, input.artifactId))
        .limit(1)
        .then(rows => rows[0]);
      if (!artifact)
        throw new TRPCError({ code: "NOT_FOUND", message: "交付物不存在" });
      const loaded = await loadVersion(
        ctx.user,
        artifact.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      if (["accepted", "deprecated"].includes(loaded.current.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "已验收或废弃版本不可修改交付物",
        });
      return database().transaction(tx => {
        const result = tx
          .update(deliveryArtifacts)
          .set({
            artifactType: input.artifactType,
            name: input.name,
            externalUrl: input.externalUrl ?? null,
            description: input.description ?? null,
            version: sql`${deliveryArtifacts.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(deliveryArtifacts.id, artifact.id),
              eq(deliveryArtifacts.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "交付物已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "delivery_artifact",
          entityId: artifact.id,
          action: "delivery.artifact_updated",
          eventType: "delivery",
          importance: "detail",
          title: `更新交付物：${input.name}`,
          uniqueKey: `delivery-artifact:${artifact.id}:v${input.expectedVersion + 1}`,
          beforeJson: artifact,
          afterJson: {
            artifactType: input.artifactType,
            name: input.name,
            externalUrl: input.externalUrl ?? null,
            description: input.description ?? null,
          },
        });
        return { ok: true };
      });
    }),

  addTestRecord: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        name: z.string().trim().min(1).max(200),
        testType: z.string().trim().min(1).max(50).default("functional"),
        scope: z.string().trim().max(5000).nullable().optional(),
        environment: z.string().trim().max(2000).nullable().optional(),
        passedCount: z.number().int().min(0),
        failedCount: z.number().int().min(0),
        conclusion: z.string().trim().max(5000).nullable().optional(),
        executedAt: z.coerce.date().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      return database().transaction(tx => {
        const created = tx
          .insert(deliveryTestRecords)
          .values({
            deliveryVersionId: input.deliveryVersionId,
            name: input.name,
            testType: input.testType,
            scope: input.scope ?? null,
            environment: input.environment ?? null,
            passedCount: input.passedCount,
            failedCount: input.failedCount,
            conclusion: input.conclusion ?? null,
            executedAt: input.executedAt ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "test_record",
          entityId: created.id,
          action: "delivery.test_created",
          eventType: "delivery",
          title: `记录测试：${created.name}`,
          summary: `${created.passedCount}项通过，${created.failedCount}项失败`,
          uniqueKey: `delivery-test:${created.id}:v0`,
        });
        return created;
      });
    }),

  updateTestRecord: protectedQuery
    .input(
      z.object({
        testRecordId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        name: z.string().trim().min(1).max(200),
        testType: z.string().trim().min(1).max(50),
        scope: z.string().trim().max(5000).nullable().optional(),
        environment: z.string().trim().max(2000).nullable().optional(),
        passedCount: z.number().int().min(0),
        failedCount: z.number().int().min(0),
        conclusion: z.string().trim().max(5000).nullable().optional(),
        executedAt: z.coerce.date().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const testRecord = await database()
        .select()
        .from(deliveryTestRecords)
        .where(eq(deliveryTestRecords.id, input.testRecordId))
        .limit(1)
        .then(rows => rows[0]);
      if (!testRecord)
        throw new TRPCError({ code: "NOT_FOUND", message: "测试记录不存在" });
      const loaded = await loadVersion(
        ctx.user,
        testRecord.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      if (["accepted", "deprecated"].includes(loaded.current.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "已验收或废弃版本不可修改测试记录",
        });
      return database().transaction(tx => {
        const result = tx
          .update(deliveryTestRecords)
          .set({
            name: input.name,
            testType: input.testType,
            scope: input.scope ?? null,
            environment: input.environment ?? null,
            passedCount: input.passedCount,
            failedCount: input.failedCount,
            conclusion: input.conclusion ?? null,
            executedAt: input.executedAt ?? null,
            version: sql`${deliveryTestRecords.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(deliveryTestRecords.id, testRecord.id),
              eq(deliveryTestRecords.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "测试记录已被其他人更新",
          });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "test_record",
          entityId: testRecord.id,
          action: "delivery.test_updated",
          eventType: "delivery",
          title: `更新测试：${input.name}`,
          summary: `${input.passedCount}项通过，${input.failedCount}项失败`,
          uniqueKey: `delivery-test:${testRecord.id}:v${input.expectedVersion + 1}`,
          beforeJson: testRecord,
          afterJson: {
            name: input.name,
            passedCount: input.passedCount,
            failedCount: input.failedCount,
            conclusion: input.conclusion ?? null,
          },
        });
        return { ok: true };
      });
    }),

  addDeployment: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        environmentType: z.enum([
          "development",
          "test",
          "staging",
          "production",
          "other",
        ]),
        environmentName: z.string().trim().min(1).max(200),
        deploymentUrl: z.string().url().max(2000).nullable().optional(),
        revision: z.string().trim().max(200).nullable().optional(),
        verificationConclusion: z
          .string()
          .trim()
          .max(5000)
          .nullable()
          .optional(),
        rollbackRevision: z.string().trim().max(200).nullable().optional(),
        deployedAt: z.coerce.date(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "edit"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      return database().transaction(tx => {
        const created = tx
          .insert(deploymentRecords)
          .values({
            deliveryVersionId: input.deliveryVersionId,
            environmentType: input.environmentType,
            environmentName: input.environmentName,
            deploymentUrl: input.deploymentUrl ?? null,
            revision: input.revision ?? null,
            verificationConclusion: input.verificationConclusion ?? null,
            rollbackRevision: input.rollbackRevision ?? null,
            deployedAt: input.deployedAt,
            deployedBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "deployment_record",
          entityId: created.id,
          action: "delivery.deployment_created",
          eventType: "delivery",
          title: `记录部署：${created.environmentName}`,
          summary: created.revision,
          uniqueKey: `delivery-deployment:${created.id}:v0`,
        });
        return created;
      });
    }),

  changeStatus: protectedQuery
    .input(
      z.object({
        deliveryVersionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        status: Status,
        acceptanceConclusion: z.string().trim().max(5000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      const loaded = await loadVersion(
        ctx.user,
        input.deliveryVersionId,
        "manage"
      );
      assertProjectVersion(
        loaded.access.project.version,
        input.expectedProjectVersion
      );
      const allowed: Record<string, string[]> = {
        draft: ["testing", "deprecated"],
        testing: ["draft", "released", "deprecated"],
        released: ["accepted", "deprecated"],
        accepted: ["deprecated"],
        deprecated: [],
      };
      if (!allowed[loaded.current.status]?.includes(input.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "不允许的交付状态变化",
        });
      if (input.status === "accepted") {
        const [artifacts, tests, deployments, links] = await Promise.all([
          database()
            .select({ id: deliveryArtifacts.id })
            .from(deliveryArtifacts)
            .where(eq(deliveryArtifacts.deliveryVersionId, loaded.current.id)),
          database()
            .select()
            .from(deliveryTestRecords)
            .where(
              eq(deliveryTestRecords.deliveryVersionId, loaded.current.id)
            ),
          database()
            .select()
            .from(deploymentRecords)
            .where(
              and(
                eq(deploymentRecords.deliveryVersionId, loaded.current.id),
                eq(deploymentRecords.status, "deployed")
              )
            ),
          database()
            .select()
            .from(deliveryRequirementLinks)
            .innerJoin(requirements, eq(requirements.id, deliveryRequirementLinks.requirementId))
            .where(and(eq(deliveryRequirementLinks.deliveryVersionId, loaded.current.id), isNull(requirements.deletedAt))),
        ]);
        if (!tests.length || tests.some(item => item.failedCount > 0))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "存在失败测试或尚未填写测试记录",
          });
        if (!artifacts.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "客户验收前必须至少添加一个交付物",
          });
        if (!links.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "客户验收前必须关联正式需求",
          });
        if (!deployments.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "客户验收前必须存在有效部署记录",
          });
        if (
          !input.acceptanceConclusion?.trim() &&
          !loaded.current.acceptanceConclusion
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "请填写客户验收结论",
          });
      }
      return database().transaction(tx => {
        const now = new Date();
        const result = tx
          .update(deliveryVersions)
          .set({
            status: input.status,
            acceptanceConclusion:
              input.acceptanceConclusion ?? loaded.current.acceptanceConclusion,
            releasedAt:
              input.status === "released" ? now : loaded.current.releasedAt,
            acceptedAt:
              input.status === "accepted" ? now : loaded.current.acceptedAt,
            version: sql`${deliveryVersions.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(deliveryVersions.id, loaded.current.id),
              eq(deliveryVersions.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "交付状态已变化" });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "delivery_version",
          entityId: loaded.current.id,
          action: "delivery.status_changed",
          eventType: "delivery",
          importance: "key",
          title: `${loaded.current.versionNo} ${loaded.current.name}状态变为${input.status}`,
          summary: input.acceptanceConclusion,
          uniqueKey: `delivery:${loaded.current.id}:status:${input.status}:v${input.expectedVersion + 1}`,
        });
        return { ok: true };
      });
    }),

  trace: protectedQuery
    .input(
      z.object({
        projectId: z.number().int().positive(),
        requirementId: z.number().int().positive().optional(),
        deliveryVersionId: z.number().int().positive().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertProjectDeliveryEnabled();
      await requireProjectAccess(
        projectActor(ctx.user),
        input.projectId,
        "read"
      );
      const links = await database()
        .select()
        .from(deliveryRequirementLinks)
        .where(eq(deliveryRequirementLinks.projectId, input.projectId));
      const filtered = input.requirementId
        ? links.filter(link => link.requirementId === input.requirementId)
        : input.deliveryVersionId
          ? links.filter(
              link => link.deliveryVersionId === input.deliveryVersionId
            )
          : links;
      const versionIds = [
        ...new Set(filtered.map(link => link.deliveryVersionId)),
      ];
      const requirementIds = [
        ...new Set(filtered.map(link => link.requirementId)),
      ];
      if (!versionIds.length)
        return {
          requirements: [],
          decisions: [],
          tasks: [],
          codeEvents: [],
          versions: [],
          tests: [],
          deployments: [],
        };
      const [
        requirementRows,
        versionRows,
        decisionLinks,
        directTaskLinks,
        requirementTaskLinks,
        testRows,
        deploymentRows,
        eventLinks,
      ] = await Promise.all([
        requirementIds.length
          ? database()
              .select()
              .from(requirements)
              .where(inArray(requirements.id, requirementIds))
          : [],
        database()
          .select()
          .from(deliveryVersions)
          .where(inArray(deliveryVersions.id, versionIds)),
        database()
          .select()
          .from(deliveryDecisionLinks)
          .where(inArray(deliveryDecisionLinks.deliveryVersionId, versionIds)),
        database()
          .select()
          .from(deliveryTaskLinks)
          .where(inArray(deliveryTaskLinks.deliveryVersionId, versionIds)),
        requirementIds.length
          ? database()
              .select()
              .from(projectTaskRequirementLinks)
              .where(
                and(
                  eq(projectTaskRequirementLinks.projectId, input.projectId),
                  inArray(
                    projectTaskRequirementLinks.requirementId,
                    requirementIds
                  )
                )
              )
          : [],
        database()
          .select()
          .from(deliveryTestRecords)
          .where(inArray(deliveryTestRecords.deliveryVersionId, versionIds)),
        database()
          .select()
          .from(deploymentRecords)
          .where(inArray(deploymentRecords.deliveryVersionId, versionIds)),
        database()
          .select()
          .from(githubEventLinks)
          .where(eq(githubEventLinks.projectId, input.projectId)),
      ]);
      const decisionIds = [
        ...new Set(decisionLinks.map(link => link.decisionId)),
      ];
      const taskIds = [
        ...new Set([
          ...directTaskLinks.map(link => link.taskId),
          ...requirementTaskLinks.map(link => link.taskId),
        ]),
      ];
      const relevantEventLinks = eventLinks.filter(link => {
        if (link.targetType === "requirement")
          return requirementIds.includes(link.targetId);
        if (link.targetType === "task") return taskIds.includes(link.targetId);
        if (link.targetType === "delivery_version")
          return versionIds.includes(link.targetId);
        return false;
      });
      const externalEventIds = [
        ...new Set(relevantEventLinks.map(link => link.externalEventId)),
      ];
      const [decisionRows, taskRows, eventRows] = await Promise.all([
        decisionIds.length
          ? database()
              .select()
              .from(decisions)
              .where(inArray(decisions.id, decisionIds))
          : [],
        taskIds.length
          ? database()
              .select()
              .from(projectPlanItems)
              .where(inArray(projectPlanItems.id, taskIds))
          : [],
        externalEventIds.length
          ? database()
              .select()
              .from(externalEvents)
              .where(inArray(externalEvents.id, externalEventIds))
          : [],
      ]);
      return {
        requirements: requirementRows,
        decisions: decisionRows,
        tasks: taskRows,
        codeEvents: eventRows,
        versions: versionRows,
        tests: testRows,
        deployments: deploymentRows,
      };
    }),
});
