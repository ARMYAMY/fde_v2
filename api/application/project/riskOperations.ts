import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { projectEvents, projectRisks } from "@db/schema";
import type { z } from "zod";
import type { riskEditFields } from "../../../contracts/riskEditing";
import type { ProjectActor } from "../../../domain/project/access";
import { canManageProject } from "../../../domain/project/access";
import { prepareRiskPeople, prepareRiskOwnerChange } from "./riskPeople";
import {
  database,
  writeMemoryChange,
} from "../../services/projectMemoryAccess";
import type { AppTransaction } from "../../queries/connection";
import { requireRiskAccess, requireRiskProject } from "./riskAccess";

type Fields = z.infer<typeof riskEditFields>;
type Create = Fields & {
  description: string;
  projectId: number;
  expectedProjectVersion: number;
  operationId?: string;
};
type Update = Fields & {
  riskId: number;
  expectedVersion: number;
  operationId?: string;
};
function receipt(
  tx: AppTransaction,
  projectId: number,
  actorId: number,
  action: string,
  input: Create | Update
) {
  const { operationId, ...body } = input;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ action, body }))
    .digest("hex");
  const uniqueKey = `risk_operation:${projectId}:${actorId}:${operationId ?? fingerprint}`;
  const prior = tx
    .select()
    .from(projectEvents)
    .where(eq(projectEvents.uniqueKey, uniqueKey))
    .get();
  if (prior && prior.metadataJson?.riskOperationHash !== fingerprint)
    throw new TRPCError({
      code: "CONFLICT",
      message: "原提交内容已变化，请重新核对",
    });
  const replay = prior
    ? tx
        .select()
        .from(projectRisks)
        .where(
          and(
            eq(projectRisks.id, Number(prior.targetId)),
            eq(projectRisks.projectId, projectId)
          )
        )
        .get()
    : undefined;
  if (prior && !replay)
    throw new TRPCError({
      code: "CONFLICT",
      message: "原操作已完成，风险已移除；不会重复创建",
    });
  return { uniqueKey, replay, metadata: { riskOperationHash: fingerprint } };
}
export function createRisk(actor: ProjectActor, input: Create) {
  return database().transaction(
    tx => {
      const access = requireRiskProject(tx, actor, input.projectId);
      const op = receipt(tx, input.projectId, actor.id, "create", input);
      if (op.replay) return op.replay;
      if (access.project.version !== input.expectedProjectVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目已更新，请重新核对后新增",
        });
      if (
        input.ownerUserId &&
        input.ownerUserId !== actor.id &&
        !canManageProject(access.actor, access.project)
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "只有项目管理者可以分配其他负责人",
        });
      prepareRiskPeople(tx, input.projectId, input.ownerUserId ?? null, []);
      const codes = tx
        .select({ code: projectRisks.code })
        .from(projectRisks)
        .where(eq(projectRisks.projectId, input.projectId))
        .all();
      const maximum = codes.reduce(
        (max, r) => Math.max(max, Number.parseInt(r.code.slice(5), 10) || 0),
        0
      );
      const row = tx
        .insert(projectRisks)
        .values({
          projectId: input.projectId,
          code: `RISK-${String(maximum + 1).padStart(3, "0")}`,
          description: input.description,
          impact: input.impact ?? null,
          likelihood: input.likelihood ?? "medium",
          mitigation: input.mitigation ?? null,
          ownerUserId: input.ownerUserId ?? null,
          createdBy: actor.id,
        })
        .returning()
        .get();
      writeMemoryChange(tx, {
        project: access.project,
        actorId: actor.id,
        entityType: "risk",
        entityId: row.id,
        action: "risk.created",
        eventType: "project_state",
        title: `新增风险：${row.code}`,
        summary: row.description,
        uniqueKey: op.uniqueKey,
        metadata: op.metadata,
        afterJson: {
          code: row.code,
          description: row.description,
          status: row.status,
        },
      });
      return row;
    },
    { behavior: "immediate" }
  );
}
export function updateRisk(actor: ProjectActor, input: Update) {
  return database().transaction(
    tx => {
      const access = requireRiskAccess(tx, actor, input.riskId);
      const op = receipt(tx, access.project.id, actor.id, "update", input);
      if (op.replay) return { ok: true, risk: op.replay };
      const {
        operationId: _operationId,
        expectedVersion,
        riskId,
        ...patch
      } = input;
      if (
        patch.ownerUserId !== undefined &&
        !canManageProject(access.actor, access.project)
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "只有项目管理者可以调整负责人",
        });
      const people = patch.ownerUserId === undefined ? undefined : prepareRiskOwnerChange(
        tx, access.project.id, input.riskId, patch.ownerUserId, actor.id
      );
      const row = tx
        .update(projectRisks)
        .set({
          ...patch,
          version: sql`${projectRisks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projectRisks.id, riskId),
            eq(projectRisks.version, expectedVersion)
          )
        )
        .returning()
        .get();
      if (!row)
        throw new TRPCError({
          code: "CONFLICT",
          message: "风险已被其他人更新，请重新核对；草稿已保留",
        });
      writeMemoryChange(tx, {
        project: access.project,
        actorId: actor.id,
        entityType: "risk",
        entityId: riskId,
        action: "risk.updated",
        eventType: "project_state",
        title: `更新风险：${row.code}`,
        uniqueKey: op.uniqueKey,
        metadata: op.metadata,
        beforeJson: people ? { ...access.risk, collaboratorIds: people.before.collaboratorIds } : access.risk,
        afterJson: people ? { ...patch, collaboratorIds: people.after.collaboratorIds } : patch,
      });
      return { ok: true, risk: row };
    },
    { behavior: "immediate" }
  );
}
