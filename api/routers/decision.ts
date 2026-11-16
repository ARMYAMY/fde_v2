import { TRPCError } from "@trpc/server";
import { and, desc, eq, like, sql } from "drizzle-orm";
import { z } from "zod";
import {
  decisions,
  decisionOptions,
  evidenceLinks,
  sourceDocuments,
} from "@db/schema";
import { createRouter, protectedQuery } from "../middleware";
import {
  assertProjectMemoryWriteEnabled,
  assertProjectSpaceEnabled,
} from "../services/featureFlags";
import {
  database,
  activityBatchKey,
  projectActor,
  requireProjectAccess,
  writeMemoryChange,
} from "../services/projectMemoryAccess";

const decisionFields = z.object({
  title: z.string().trim().min(1).max(200),
  background: z.string().trim().max(5000).nullable().optional(),
  problem: z.string().trim().max(5000).nullable().optional(),
  finalChoice: z.string().trim().max(5000).nullable().optional(),
  rationale: z.string().trim().max(5000).nullable().optional(),
});
const optionFields = z.object({
  title: z.string().trim().min(1).max(200),
  pros: z.string().trim().max(3000).nullable().optional(),
  cons: z.string().trim().max(3000).nullable().optional(),
  cost: z.string().trim().max(2000).nullable().optional(),
  risk: z.string().trim().max(2000).nullable().optional(),
  selected: z.boolean().default(false),
  rejectionReason: z.string().trim().max(2000).nullable().optional(),
});

function snap(row: typeof decisions.$inferSelect): Record<string, unknown> {
  return {
    code: row.code,
    title: row.title,
    background: row.background,
    problem: row.problem,
    finalChoice: row.finalChoice,
    rationale: row.rationale,
    status: row.status,
    supersededByDecisionId: row.supersededByDecisionId,
    terminalReason: row.terminalReason,
  };
}
async function load(
  user: { id: number; role: string },
  id: number,
  mode: "read" | "edit" | "manage"
) {
  const rows = await database()
    .select()
    .from(decisions)
    .where(eq(decisions.id, id))
    .limit(1);
  if (!rows[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "决策不存在" });
  return {
    current: rows[0],
    access: await requireProjectAccess(
      projectActor(user),
      rows[0].projectId,
      mode
    ),
  };
}
type DecisionTx = Parameters<Parameters<ReturnType<typeof import("../queries/connection").getDb>["transaction"]>[0]>[0];

function nextCode(tx: DecisionTx, projectId: number) {
  const latest = tx
    .select({ code: decisions.code })
    .from(decisions)
    .where(
      and(eq(decisions.projectId, projectId), like(decisions.code, "DEC-%"))
    )
    .orderBy(desc(decisions.code))
    .limit(1)
    .get() as { code: string } | undefined;
  const n = latest ? Number.parseInt(latest.code.slice(4), 10) + 1 : 1;
  return `DEC-${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

export const decisionRouter = createRouter({
  list: protectedQuery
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
        .from(decisions)
        .where(eq(decisions.projectId, input.projectId))
        .orderBy(desc(decisions.id));
    }),
  get: protectedQuery
    .input(z.object({ decisionId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const { current } = await load(ctx.user, input.decisionId, "read");
      const [options, sources] = await Promise.all([
        database()
          .select()
          .from(decisionOptions)
          .where(eq(decisionOptions.decisionId, current.id))
          .orderBy(decisionOptions.id),
        database()
          .select({
            id: sourceDocuments.id,
            title: sourceDocuments.title,
            sourceType: sourceDocuments.sourceType,
            occurredAt: sourceDocuments.occurredAt,
          })
          .from(evidenceLinks)
          .innerJoin(
            sourceDocuments,
            eq(sourceDocuments.id, evidenceLinks.sourceDocumentId)
          )
          .where(
            and(
              eq(evidenceLinks.entityType, "decision"),
              eq(evidenceLinks.entityId, current.id)
            )
          ),
      ]);
      return { ...current, options, sources };
    }),
  create: protectedQuery
    .input(
      decisionFields.extend({
        projectId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        activityId: z.string().uuid().optional(),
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
          .insert(decisions)
          .values({
            projectId: input.projectId,
            code: nextCode(tx, input.projectId),
            title: input.title,
            background: input.background ?? null,
            problem: input.problem ?? null,
            finalChoice: input.finalChoice ?? null,
            rationale: input.rationale ?? null,
            createdBy: ctx.user.id,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: created.id,
          action: "decision.created",
          eventType: "decision",
          title: `创建决策草稿：${created.code} ${created.title}`,
          uniqueKey: `decision:${created.id}:v0`,
          batchKey: activityBatchKey(input.projectId, ctx.user.id, input.activityId),
          afterJson: snap(created),
        });
        return created;
      });
    }),
  update: protectedQuery
    .input(
      decisionFields
        .partial()
        .extend({
          decisionId: z.number().int().positive(),
          expectedVersion: z.number().int().nonnegative(),
          expectedProjectVersion: z.number().int().nonnegative(),
        })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "edit");
      if (loaded.current.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "已确认决策不可直接覆盖，请创建替代决策",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      const changes = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.background !== undefined
          ? { background: input.background }
          : {}),
        ...(input.problem !== undefined ? { problem: input.problem } : {}),
        ...(input.finalChoice !== undefined
          ? { finalChoice: input.finalChoice }
          : {}),
        ...(input.rationale !== undefined
          ? { rationale: input.rationale }
          : {}),
      };
      return database().transaction(tx => {
        const result = tx
          .update(decisions)
          .set({
            ...changes,
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, loaded.current.id),
              eq(decisions.version, input.expectedVersion),
              eq(decisions.status, "proposed")
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "决策已被其他人更新",
          });
        const after = {
          ...loaded.current,
          ...changes,
          version: loaded.current.version + 1,
        };
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: loaded.current.id,
          action: "decision.updated",
          eventType: "decision",
          title: `更新决策草稿：${loaded.current.code} ${after.title}`,
          uniqueKey: `decision:${loaded.current.id}:v${after.version}`,
          beforeJson: snap(loaded.current),
          afterJson: snap(after),
        });
        return after;
      });
    }),
  confirm: protectedQuery
    .input(
      z.object({
        decisionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        confirmationNote: z.string().trim().max(1000).nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "manage");
      if (loaded.current.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只有决策草稿可以确认",
        });
      if (
        !loaded.current.finalChoice?.trim() ||
        !loaded.current.rationale?.trim()
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "确认前必须填写最终方案和决策依据",
        });
      const count = await database()
        .select({ n: sql<number>`count(*)` })
        .from(evidenceLinks)
        .where(
          and(
            eq(evidenceLinks.entityType, "decision"),
            eq(evidenceLinks.entityId, loaded.current.id)
          )
        );
      if (!count[0]?.n && !input.confirmationNote?.trim())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "确认前请关联来源资料或填写人工确认说明",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const now = new Date();
        const result = tx
          .update(decisions)
          .set({
            status: "confirmed",
            confirmationNote: input.confirmationNote ?? null,
            confirmedBy: ctx.user.id,
            confirmedAt: now,
            version: sql`${decisions.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(decisions.id, loaded.current.id),
              eq(decisions.version, input.expectedVersion),
              eq(decisions.status, "proposed")
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "决策状态已变化" });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: loaded.current.id,
          action: "decision.confirmed",
          eventType: "decision",
          title: `确认决策：${loaded.current.code} ${loaded.current.title}`,
          summary: input.confirmationNote,
          uniqueKey: `decision:${loaded.current.id}:confirmed`,
          beforeJson: snap(loaded.current),
          afterJson: { ...snap(loaded.current), status: "confirmed" },
        });
        return { ok: true };
      });
    }),
  cancel: protectedQuery
    .input(
      z.object({
        decisionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(1000),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "manage");
      if (!["proposed", "confirmed"].includes(loaded.current.status))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "当前决策不可取消",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const result = tx
          .update(decisions)
          .set({
            status: "cancelled",
            terminalReason: input.reason,
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, loaded.current.id),
              eq(decisions.version, input.expectedVersion),
              eq(decisions.status, loaded.current.status)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({ code: "CONFLICT", message: "决策状态已变化" });
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: loaded.current.id,
          action: "decision.cancelled",
          eventType: "decision",
          title: `取消决策：${loaded.current.code} ${loaded.current.title}`,
          summary: input.reason,
          uniqueKey: `decision:${loaded.current.id}:cancelled`,
          beforeJson: { status: loaded.current.status },
          afterJson: { status: "cancelled", reason: input.reason },
        });
        return { ok: true };
      });
    }),
  supersede: protectedQuery
    .input(
      z.object({
        decisionId: z.number().int().positive(),
        replacementDecisionId: z.number().int().positive(),
        expectedVersion: z.number().int().nonnegative(),
        replacementExpectedVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(1000),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const old = await load(ctx.user, input.decisionId, "manage");
      const replacement = await load(
        ctx.user,
        input.replacementDecisionId,
        "manage"
      );
      if (
        old.current.projectId !== replacement.current.projectId ||
        old.current.status !== "confirmed" ||
        replacement.current.status !== "confirmed" ||
        old.current.id === replacement.current.id
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "替代决策必须是同项目中另一条已确认决策",
        });
      if (replacement.current.version !== input.replacementExpectedVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "替代决策已被其他人更新",
        });
      if (old.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const replacementStillConfirmed = tx
          .select({ id: decisions.id })
          .from(decisions)
          .where(
            and(
              eq(decisions.id, replacement.current.id),
              eq(decisions.version, input.replacementExpectedVersion),
              eq(decisions.status, "confirmed")
            )
          )
          .get();
        if (!replacementStillConfirmed)
          throw new TRPCError({
            code: "CONFLICT",
            message: "替代决策状态已变化",
          });
        const result = tx
          .update(decisions)
          .set({
            status: "superseded",
            supersededByDecisionId: replacement.current.id,
            terminalReason: input.reason,
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, old.current.id),
              eq(decisions.version, input.expectedVersion),
              eq(decisions.status, "confirmed")
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "原决策状态已变化",
          });
        writeMemoryChange(tx, {
          project: old.access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: old.current.id,
          action: "decision.superseded",
          eventType: "decision",
          title: `决策被替代：${old.current.code} → ${replacement.current.code}`,
          summary: input.reason,
          uniqueKey: `decision:${old.current.id}:superseded:${replacement.current.id}`,
          beforeJson: { status: "confirmed" },
          afterJson: {
            status: "superseded",
            replacementDecisionId: replacement.current.id,
          },
        });
        return { ok: true };
      });
    }),
  addOption: protectedQuery
    .input(
      optionFields.extend({
        decisionId: z.number().int().positive(),
        expectedDecisionVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "edit");
      if (loaded.current.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只能修改草稿决策的候选方案",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const lock = tx
          .update(decisions)
          .set({
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, loaded.current.id),
              eq(decisions.version, input.expectedDecisionVersion),
              eq(decisions.status, "proposed")
            )
          )
          .run();
        if (lock.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "决策已更新或已确认",
          });
        const option = tx
          .insert(decisionOptions)
          .values({
            decisionId: input.decisionId,
            title: input.title,
            pros: input.pros ?? null,
            cons: input.cons ?? null,
            cost: input.cost ?? null,
            risk: input.risk ?? null,
            selected: input.selected ? 1 : 0,
            rejectionReason: input.rejectionReason ?? null,
          })
          .returning()
          .get();
        writeMemoryChange(tx, {
          project: loaded.access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: loaded.current.id,
          action: "decision.option_added",
          eventType: "decision",
          title: `新增候选方案：${loaded.current.code} · ${option.title}`,
          uniqueKey: `decision:${loaded.current.id}:option:${option.id}:created`,
          afterJson: { optionId: option.id, title: option.title },
        });
        return option;
      });
    }),
  updateOption: protectedQuery
    .input(
      optionFields
        .partial()
        .extend({
          optionId: z.number().int().positive(),
          expectedVersion: z.number().int().nonnegative(),
          expectedDecisionVersion: z.number().int().nonnegative(),
          expectedProjectVersion: z.number().int().nonnegative(),
        })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const rows = await database()
        .select({ option: decisionOptions, decision: decisions })
        .from(decisionOptions)
        .innerJoin(decisions, eq(decisions.id, decisionOptions.decisionId))
        .where(eq(decisionOptions.id, input.optionId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "候选方案不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].decision.projectId,
        "edit"
      );
      if (rows[0].decision.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只能修改草稿决策的候选方案",
        });
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      const changes = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.pros !== undefined ? { pros: input.pros } : {}),
        ...(input.cons !== undefined ? { cons: input.cons } : {}),
        ...(input.cost !== undefined ? { cost: input.cost } : {}),
        ...(input.risk !== undefined ? { risk: input.risk } : {}),
        ...(input.selected !== undefined
          ? { selected: input.selected ? 1 : 0 }
          : {}),
        ...(input.rejectionReason !== undefined
          ? { rejectionReason: input.rejectionReason }
          : {}),
      };
      return database().transaction(tx => {
        const lock = tx
          .update(decisions)
          .set({
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, rows[0].decision.id),
              eq(decisions.version, input.expectedDecisionVersion),
              eq(decisions.status, "proposed")
            )
          )
          .run();
        if (lock.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "决策已更新或已确认",
          });
        const result = tx
          .update(decisionOptions)
          .set({
            ...changes,
            version: sql`${decisionOptions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisionOptions.id, input.optionId),
              eq(decisionOptions.version, input.expectedVersion)
            )
          )
          .run();
        if (result.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "候选方案已被更新",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: rows[0].decision.id,
          action: "decision.option_updated",
          eventType: "decision",
          title: `更新候选方案：${rows[0].decision.code}`,
          uniqueKey: `decision:${rows[0].decision.id}:option:${input.optionId}:v${rows[0].option.version + 1}`,
          afterJson: { optionId: input.optionId, ...changes },
        });
        return { ok: true };
      });
    }),
  removeDraftOption: protectedQuery
    .input(
      z.object({
        optionId: z.number().int().positive(),
        expectedDecisionVersion: z.number().int().nonnegative(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const rows = await database()
        .select({ option: decisionOptions, decision: decisions })
        .from(decisionOptions)
        .innerJoin(decisions, eq(decisions.id, decisionOptions.decisionId))
        .where(eq(decisionOptions.id, input.optionId))
        .limit(1);
      if (!rows[0])
        throw new TRPCError({ code: "NOT_FOUND", message: "候选方案不存在" });
      const access = await requireProjectAccess(
        projectActor(ctx.user),
        rows[0].decision.projectId,
        "edit"
      );
      if (rows[0].decision.status !== "proposed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "只能删除草稿决策的候选方案",
        });
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const lock = tx
          .update(decisions)
          .set({
            version: sql`${decisions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(decisions.id, rows[0].decision.id),
              eq(decisions.version, input.expectedDecisionVersion),
              eq(decisions.status, "proposed")
            )
          )
          .run();
        if (lock.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "决策已更新或已确认",
          });
        const removed = tx
          .delete(decisionOptions)
          .where(eq(decisionOptions.id, input.optionId))
          .run();
        if (removed.changes !== 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: "候选方案已不存在",
          });
        writeMemoryChange(tx, {
          project: access.project,
          actorId: ctx.user.id,
          entityType: "decision",
          entityId: rows[0].decision.id,
          action: "decision.option_removed",
          eventType: "decision",
          title: `删除候选方案：${rows[0].decision.code}`,
          summary: rows[0].option.title,
          uniqueKey: `decision:${rows[0].decision.id}:option:${input.optionId}:removed`,
          beforeJson: { optionId: input.optionId, title: rows[0].option.title },
        });
        return { ok: true };
      });
    }),
  linkSource: protectedQuery
    .input(
      z.object({
        decisionId: z.number().int().positive(),
        sourceDocumentId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
        activityId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "edit");
      const source = await database()
        .select()
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.id, input.sourceDocumentId),
            eq(sourceDocuments.projectId, loaded.current.projectId),
            sql`${sourceDocuments.archivedAt} IS NULL`
          )
        )
        .limit(1);
      if (!source[0])
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "来源资料不存在或不属于该项目",
        });
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const link = tx
          .insert(evidenceLinks)
          .values({
            projectId: loaded.current.projectId,
            entityType: "decision",
            entityId: loaded.current.id,
            sourceDocumentId: input.sourceDocumentId,
            createdBy: ctx.user.id,
          })
          .onConflictDoNothing()
          .run();
        if (link.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "decision",
            entityId: loaded.current.id,
            action: "decision.source_linked",
            eventType: "decision",
            title: `决策关联资料：${loaded.current.code}`,
            summary: source[0].title,
            uniqueKey: `decision:${loaded.current.id}:source:${input.sourceDocumentId}`,
            batchKey: activityBatchKey(loaded.current.projectId, ctx.user.id, input.activityId),
          });
        return { linked: link.changes === 1 };
      });
    }),
  unlinkSource: protectedQuery
    .input(
      z.object({
        decisionId: z.number().int().positive(),
        sourceDocumentId: z.number().int().positive(),
        expectedProjectVersion: z.number().int().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertProjectMemoryWriteEnabled();
      const loaded = await load(ctx.user, input.decisionId, "edit");
      if (loaded.access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请刷新后重试",
        });
      return database().transaction(tx => {
        const deleted = tx
          .delete(evidenceLinks)
          .where(
            and(
              eq(evidenceLinks.entityType, "decision"),
              eq(evidenceLinks.entityId, loaded.current.id),
              eq(evidenceLinks.sourceDocumentId, input.sourceDocumentId)
            )
          )
          .run();
        if (deleted.changes)
          writeMemoryChange(tx, {
            project: loaded.access.project,
            actorId: ctx.user.id,
            entityType: "decision",
            entityId: loaded.current.id,
            action: "decision.source_unlinked",
            eventType: "decision",
            title: `决策移除资料关联：${loaded.current.code}`,
            uniqueKey: `decision:${loaded.current.id}:source:${input.sourceDocumentId}:removed:v${loaded.current.version}`,
          });
        return { unlinked: deleted.changes === 1 };
      });
    }),
});
