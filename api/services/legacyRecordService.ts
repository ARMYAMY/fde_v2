import { TRPCError } from "@trpc/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  actionItems,
  auditLogs,
  legacyRecordAssignments,
  milestones,
  projects,
  projectSourceLinks,
  weeklyProgress,
} from "@db/schema";
import type { LegacySourceType } from "@contracts/legacyRecords";
import { getDb } from "../queries/connection";
import {
  findLegacyAssignment,
  resolveLegacySource,
} from "../repositories/legacyRecordRepository";
import {
  getActiveMembership as getMembership,
  getProjectRow,
  listProjects,
} from "../repositories/projectRepository";
import { canEditProject, type ProjectActor } from "./projectPolicy";
import { assertCanReadVisitRawData } from "./visitAccessPolicy";
import { enqueueDomainEvent } from "./domainOutbox";

type ProjectTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

function missingSource(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "历史资料不存在或缺少客户归属" });
}

export function assertMatchingCustomer(sourceCustomerGroupId: number, projectCustomerGroupId: number) {
  if (sourceCustomerGroupId !== projectCustomerGroupId) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "历史资料与项目不属于同一客户" });
  }
}

async function sourceOrThrow(sourceType: LegacySourceType, sourceId: number) {
  const source = await resolveLegacySource(sourceType, sourceId);
  if (!source) missingSource();
  return source;
}

async function editableProjectOrThrow(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
  const membership = actor.role === "admin" ? null : await getMembership(projectId, actor.id);
  if (!canEditProject(actor, project, membership)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "没有项目资料归属权限" });
  }
  return project;
}

async function assertSensitiveSourceAccess(
  actor: ProjectActor,
  sourceType: LegacySourceType,
  visitId: number | null
) {
  if (sourceType === "transcript" && visitId != null) {
    await assertCanReadVisitRawData(actor, visitId);
  }
}

export async function suggestLegacyAssignments(
  actor: ProjectActor,
  sourceType: LegacySourceType,
  sourceId: number
) {
  const source = await sourceOrThrow(sourceType, sourceId);
  await assertSensitiveSourceAccess(actor, sourceType, source.visitId);
  const result = await listProjects(actor, {
    customerGroupId: source.customerGroupId,
    limit: 100,
  });
  const editableProjects = (
    await Promise.all(
      result.items.map(async (project) => {
        if (actor.role === "admin") return project;
        const membership = await getMembership(project.id, actor.id);
        return canEditProject(actor, project, membership) ? project : null;
      })
    )
  ).filter((project): project is NonNullable<typeof project> => project !== null);
  return {
    source,
    projects: editableProjects.map((project) => ({
      id: project.id,
      code: project.code,
      name: project.name,
      businessType: project.businessType,
      status: project.status,
      startAt: project.startAt,
      dueAt: project.dueAt,
      version: project.version,
    })),
  };
}

function assignExecutionSource(
  tx: ProjectTx,
  sourceType: LegacySourceType,
  sourceId: number,
  projectId: number
) {
  if (sourceType === "action_item") {
    const current = tx
      .select({ projectId: actionItems.projectId })
      .from(actionItems)
      .where(eq(actionItems.id, sourceId))
      .get();
    if (!current) missingSource();
    if (current.projectId === projectId) return;
    if (current.projectId != null) {
      throw new TRPCError({ code: "CONFLICT", message: "行动项已经归属于其他项目" });
    }
    tx.update(actionItems)
      .set({ projectId, version: sql`${actionItems.version} + 1`, updatedAt: new Date() })
      .where(and(eq(actionItems.id, sourceId), isNull(actionItems.projectId)))
      .run();
    return;
  }
  if (sourceType === "milestone") {
    const current = tx
      .select({ projectId: milestones.projectId })
      .from(milestones)
      .where(eq(milestones.id, sourceId))
      .get();
    if (!current) missingSource();
    if (current.projectId === projectId) return;
    if (current.projectId != null) {
      throw new TRPCError({ code: "CONFLICT", message: "里程碑已经归属于其他项目" });
    }
    tx.update(milestones)
      .set({ projectId, updatedAt: new Date() })
      .where(and(eq(milestones.id, sourceId), isNull(milestones.projectId)))
      .run();
    return;
  }
  const current = tx
    .select({ projectId: weeklyProgress.projectId })
    .from(weeklyProgress)
    .where(eq(weeklyProgress.id, sourceId))
    .get();
  if (!current) missingSource();
  if (current.projectId === projectId) return;
  if (current.projectId != null) {
    throw new TRPCError({ code: "CONFLICT", message: "周进展已经归属于其他项目" });
  }
  tx.update(weeklyProgress)
    .set({ projectId, updatedAt: new Date() })
    .where(and(eq(weeklyProgress.id, sourceId), isNull(weeklyProgress.projectId)))
    .run();
}

export async function confirmLegacyAssignment(
  actor: ProjectActor,
  input: {
    sourceType: LegacySourceType;
    sourceId: number;
    projectId: number;
    expectedProjectVersion: number;
    assignmentId?: number;
    expectedAssignmentVersion?: number;
  }
) {
  const source = await sourceOrThrow(input.sourceType, input.sourceId);
  await assertSensitiveSourceAccess(actor, input.sourceType, source.visitId);
  const project = await editableProjectOrThrow(actor, input.projectId);
  assertMatchingCustomer(source.customerGroupId, project.customerGroupId);

  const selectedAssignment = input.assignmentId
    ? await findLegacyAssignment(input.assignmentId)
    : null;
  if (input.assignmentId && !selectedAssignment) {
    throw new TRPCError({ code: "NOT_FOUND", message: "归属建议不存在" });
  }
  if (
    selectedAssignment &&
    (selectedAssignment.sourceType !== input.sourceType ||
      selectedAssignment.sourceId !== input.sourceId ||
      selectedAssignment.suggestedProjectId !== input.projectId)
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "归属建议与所选资料或项目不匹配" });
  }
  if (selectedAssignment?.status === "confirmed") {
    return { success: true as const, changed: false, projectVersion: project.version };
  }
  if (selectedAssignment && input.expectedAssignmentVersion !== selectedAssignment.version) {
    throw new TRPCError({ code: "CONFLICT", message: "归属建议已被其他人处理" });
  }

  return getDb().transaction((tx) => {
    const projectUpdate = tx
      .update(projects)
      .set({
        version: sql`${projects.version} + 1`,
        memoryRevision: sql`${projects.memoryRevision} + 1`,
        summaryStatus: "stale",
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, project.id), eq(projects.version, input.expectedProjectVersion)))
      .run();
    if (projectUpdate.changes !== 1) {
      throw new TRPCError({ code: "CONFLICT", message: "项目已被其他人更新，请刷新后重试" });
    }

    if (source.assignmentMode === "multi") {
      tx.insert(projectSourceLinks)
        .values({
          projectId: project.id,
          customerGroupId: source.customerGroupId,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          visibility: "project",
          createdBy: actor.id,
        })
        .onConflictDoNothing()
        .run();
    } else {
      assignExecutionSource(tx, input.sourceType, input.sourceId, project.id);
    }

    let assignmentId = selectedAssignment?.id;
    if (selectedAssignment) {
      const updated = tx
        .update(legacyRecordAssignments)
        .set({
          status: "confirmed",
          reviewedBy: actor.id,
          reviewedAt: new Date(),
          reviewReason: "人工确认归属",
          version: sql`${legacyRecordAssignments.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(legacyRecordAssignments.id, selectedAssignment.id),
            eq(legacyRecordAssignments.version, selectedAssignment.version),
            eq(legacyRecordAssignments.status, selectedAssignment.status)
          )
        )
        .run();
      if (updated.changes !== 1) {
        throw new TRPCError({ code: "CONFLICT", message: "归属建议已被其他人处理" });
      }
    } else {
      const existing = tx
        .select({ id: legacyRecordAssignments.id })
        .from(legacyRecordAssignments)
        .where(
          and(
            eq(legacyRecordAssignments.sourceType, input.sourceType),
            eq(legacyRecordAssignments.sourceId, input.sourceId),
            eq(legacyRecordAssignments.suggestedProjectId, project.id)
          )
        )
        .get();
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "该资料已有归属建议，请刷新后处理" });
      }
      assignmentId = tx
        .insert(legacyRecordAssignments)
        .values({
          customerGroupId: source.customerGroupId,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          suggestedProjectId: project.id,
          status: "confirmed",
          reviewedBy: actor.id,
          reviewedAt: new Date(),
          reviewReason: "人工直接归属",
        })
        .returning({ id: legacyRecordAssignments.id })
        .get().id;
    }

    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "legacy_record_assignment",
        entityId: assignmentId!,
        action: "legacy_record.confirmed",
        beforeJson: selectedAssignment
          ? { status: selectedAssignment.status, version: selectedAssignment.version }
          : null,
        afterJson: {
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          projectId: project.id,
          status: "confirmed",
        },
        source: "human",
      })
      .run();
    enqueueDomainEvent(tx, {
      eventType: "project.source_link.confirmed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: {
        projectId: project.id,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        assignmentMode: source.assignmentMode,
      },
    });
    return { success: true as const, changed: true, projectVersion: project.version + 1 };
  });
}

export async function rejectLegacyAssignment(
  actor: ProjectActor,
  input: { assignmentId: number; expectedVersion: number; reason: string }
) {
  const assignment = await findLegacyAssignment(input.assignmentId);
  if (!assignment) throw new TRPCError({ code: "NOT_FOUND", message: "归属建议不存在" });
  await editableProjectOrThrow(actor, assignment.suggestedProjectId);
  if (assignment.status !== "pending") {
    throw new TRPCError({ code: "CONFLICT", message: "归属建议已经处理" });
  }
  return getDb().transaction((tx) => {
    const updated = tx
      .update(legacyRecordAssignments)
      .set({
        status: "rejected",
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        reviewReason: input.reason,
        version: sql`${legacyRecordAssignments.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(legacyRecordAssignments.id, assignment.id),
          eq(legacyRecordAssignments.status, "pending"),
          eq(legacyRecordAssignments.version, input.expectedVersion)
        )
      )
      .run();
    if (updated.changes !== 1) {
      throw new TRPCError({ code: "CONFLICT", message: "归属建议已被其他人处理" });
    }
    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "legacy_record_assignment",
        entityId: assignment.id,
        action: "legacy_record.rejected",
        beforeJson: { status: assignment.status, version: assignment.version },
        afterJson: { status: "rejected", reason: input.reason },
        source: "human",
      })
      .run();
    return { success: true as const };
  });
}
