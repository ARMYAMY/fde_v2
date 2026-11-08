import { TRPCError } from "@trpc/server";
import { and, desc, eq, like, sql } from "drizzle-orm";
import {
  auditLogs,
  customerGroups,
  projectMembers,
  projectEvents,
  projects,
  projectStateHistory,
  stages,
  users,
} from "@db/schema";
import { type z } from "zod";
import {
  ProjectCreateSchema,
  ProjectUpdateSchema,
  type ProjectMemberRole,
} from "@contracts/project";
import { getDb } from "../queries/connection";
import {
  getActiveMembership,
  getProjectRow,
} from "../repositories/projectRepository";
import {
  canEditProject,
  canManageProject,
  type ProjectActor,
} from "./projectPolicy";
import { enqueueDomainEvent } from "./domainOutbox";

type ProjectRow = typeof projects.$inferSelect;
type ProjectTx = Parameters<
  Parameters<ReturnType<typeof getDb>["transaction"]>[0]
>[0];

function notFound(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "项目不存在或无权访问" });
}

function conflict(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: "项目已被其他人更新，请刷新后重试",
  });
}

function projectCode(tx: ProjectTx) {
  const year = new Date().getFullYear();
  const prefix = `FDE-${year}-`;
  const latest = tx
    .select({ code: projects.code })
    .from(projects)
    .where(like(projects.code, `${prefix}%`))
    .orderBy(desc(projects.code))
    .limit(1)
    .get();
  const sequence = latest
    ? Number.parseInt(latest.code.slice(prefix.length), 10) + 1
    : 1;
  return `${prefix}${String(Number.isFinite(sequence) ? sequence : 1).padStart(4, "0")}`;
}

function writeAudit(
  tx: ProjectTx,
  actorId: number,
  entityType: string,
  entityId: number,
  action: string,
  beforeJson: Record<string, unknown> | null,
  afterJson: Record<string, unknown> | null
) {
  tx.insert(auditLogs)
    .values({
      actorUserId: actorId,
      entityType,
      entityId,
      action,
      beforeJson,
      afterJson,
      source: "human",
    })
    .run();
}

function writeStateHistory(
  tx: ProjectTx,
  projectId: number,
  changeType: string,
  actorId: number,
  beforeJson: Record<string, unknown> | null,
  afterJson: Record<string, unknown> | null,
  reason?: string | null
) {
  const history = tx
    .insert(projectStateHistory)
    .values({
      projectId,
      changeType,
      changedBy: actorId,
      beforeJson,
      afterJson,
      reason,
    })
    .returning()
    .get();
  tx.insert(projectEvents)
    .values({
      projectId,
      eventType: "project_state",
      title: `项目变化：${changeType}`,
      summary: reason ?? null,
      occurredAt: history.createdAt ?? new Date(),
      sourceState: "human",
      targetType: "project",
      targetId: projectId,
      actionType: `project.${changeType}`,
      importance: "key",
      uniqueKey: `project_state_history:${history.id}`,
      createdBy: actorId,
    })
    .onConflictDoNothing()
    .run();
}

async function approvedUserOrThrow(userId: number) {
  const row = await getDb()
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row[0] || row[0].status !== "approved") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "项目成员必须是正常账号",
    });
  }
}

async function validStageOrThrow(stageId: number, businessType: string) {
  const row = await getDb()
    .select({ id: stages.id, stageType: stages.stageType })
    .from(stages)
    .where(eq(stages.id, stageId))
    .limit(1);
  if (!row[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "阶段不存在" });
  if (row[0].stageType !== businessType) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "阶段类型与商机/项目类型不匹配",
    });
  }
}

async function editableProject(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) notFound();
  const membership =
    actor.role === "admin"
      ? null
      : await getActiveMembership(projectId, actor.id);
  if (!canEditProject(actor, project, membership)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "没有项目编辑权限" });
  }
  return { project, membership };
}

async function manageableProject(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) notFound();
  if (!canManageProject(actor, project)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或管理员可以执行该操作",
    });
  }
  return project;
}

export async function createProject(
  actor: ProjectActor,
  input: z.infer<typeof ProjectCreateSchema>
) {
  if (actor.role !== "admin" && actor.id !== input.ownerUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "普通用户只能把自己设为项目负责人",
    });
  }
  await approvedUserOrThrow(input.ownerUserId);
  if (input.stageId != null)
    await validStageOrThrow(input.stageId, input.businessType);
  const group = await getDb()
    .select({ id: customerGroups.id })
    .from(customerGroups)
    .where(eq(customerGroups.id, input.customerGroupId))
    .limit(1);
  if (!group[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });

  return getDb().transaction(tx => {
    const code = projectCode(tx);
    const created = tx
      .insert(projects)
      .values({
        code,
        customerGroupId: input.customerGroupId,
        name: input.name,
        businessType: input.businessType,
        stageId: input.stageId ?? null,
        accessLevel: input.accessLevel,
        objective: input.objective ?? null,
        ownerUserId: input.ownerUserId,
        riskLevel: input.riskLevel,
        startAt: input.startAt ?? null,
        dueAt: input.dueAt ?? null,
      })
      .returning()
      .get();
    tx.insert(projectMembers)
      .values({
        projectId: created.id,
        userId: input.ownerUserId,
        // 负责人身份由 projects.owner_user_id 决定；成员角色记录实际工作职责。
        role: input.ownerMemberRole ?? "fde",
        canViewConfidential: 1,
        createdBy: actor.id,
      })
      .run();
    writeStateHistory(tx, created.id, "created", actor.id, null, {
      businessType: created.businessType,
      status: created.status,
      stageId: created.stageId,
      ownerUserId: created.ownerUserId,
      accessLevel: created.accessLevel,
    });
    writeAudit(tx, actor.id, "project", created.id, "project.created", null, {
      code: created.code,
      customerGroupId: created.customerGroupId,
      ownerUserId: created.ownerUserId,
    });
    enqueueDomainEvent(tx, {
      eventType: "project.created",
      aggregateType: "project",
      aggregateId: created.id,
      aggregateVersion: created.version,
      payload: {
        projectId: created.id,
        customerGroupId: created.customerGroupId,
      },
    });
    return created;
  });
}

export async function updateProject(
  actor: ProjectActor,
  input: z.infer<typeof ProjectUpdateSchema>
) {
  const { project } = await editableProject(actor, input.projectId);
  const accessLevelChanged = input.accessLevel !== undefined && input.accessLevel !== project.accessLevel;
  if (accessLevelChanged && !canManageProject(actor, project)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "只有项目负责人或管理员可以修改访问级别",
    });
  }
  const changes = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.background !== undefined ? { background: input.background } : {}),
    ...(input.objective !== undefined ? { objective: input.objective } : {}),
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.currentSituation !== undefined
      ? { currentSituation: input.currentSituation }
      : {}),
    ...(accessLevelChanged
      ? { accessLevel: input.accessLevel }
      : {}),
    ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
    ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
    ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
  };
  if (Object.keys(changes).length === 0) return project;
  const now = new Date();
  return getDb().transaction(tx => {
    const result = tx
      .update(projects)
      .set({
        ...changes,
        version: sql`${projects.version} + 1`,
        memoryRevision: sql`${projects.memoryRevision} + 1`,
        summaryStatus: "stale",
        updatedAt: now,
      })
      .where(
        and(
          eq(projects.id, project.id),
          eq(projects.version, input.expectedVersion)
        )
      )
      .run();
    if (result.changes !== 1) conflict();
    const after = { ...project, ...changes, version: project.version + 1 };
    writeAudit(
      tx,
      actor.id,
      "project",
      project.id,
      "project.updated",
      project,
      after
    );
    if (
      input.accessLevel !== undefined &&
      input.accessLevel !== project.accessLevel
    ) {
      writeStateHistory(
        tx,
        project.id,
        "access_level_changed",
        actor.id,
        { accessLevel: project.accessLevel },
        { accessLevel: input.accessLevel }
      );
    }
    enqueueDomainEvent(tx, {
      eventType: "project.updated",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: { projectId: project.id, changedFields: Object.keys(changes) },
    });
    return after;
  });
}

export async function changeProjectStage(
  actor: ProjectActor,
  input: {
    projectId: number;
    stageId: number | null;
    expectedVersion: number;
    reason: string;
  }
) {
  const { project } = await editableProject(actor, input.projectId);
  if (input.stageId != null) {
    await validStageOrThrow(input.stageId, project.businessType);
  }
  return mutateProjectState(
    actor,
    project,
    input.expectedVersion,
    "stage_changed",
    input.reason,
    {
      stageId: input.stageId,
    }
  );
}

export async function convertProject(
  actor: ProjectActor,
  input: { projectId: number; expectedVersion: number; reason: string }
) {
  const project = await manageableProject(actor, input.projectId);
  if (project.businessType !== "opportunity") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "只有商机可以转换为项目",
    });
  }
  return mutateProjectState(
    actor,
    project,
    input.expectedVersion,
    "converted_to_project",
    input.reason,
    {
      businessType: "project",
    }
  );
}

export async function archiveProject(
  actor: ProjectActor,
  input: { projectId: number; expectedVersion: number; reason: string }
) {
  const project = await manageableProject(actor, input.projectId);
  if (project.status === "archived") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "项目已经归档" });
  }
  return mutateProjectState(
    actor,
    project,
    input.expectedVersion,
    "archived",
    input.reason,
    {
      status: "archived",
    }
  );
}

export async function changeProjectStatus(
  actor: ProjectActor,
  input: {
    projectId: number;
    status: "active" | "on_hold" | "completed";
    expectedVersion: number;
    reason: string;
  }
) {
  const project = await manageableProject(actor, input.projectId);
  if (project.status === "archived") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "归档项目不能直接变更状态",
    });
  }
  if (project.status === input.status) return project;
  return mutateProjectState(
    actor,
    project,
    input.expectedVersion,
    "status_changed",
    input.reason,
    {
      status: input.status,
      completedAt: input.status === "completed" ? new Date() : null,
    }
  );
}

function mutateProjectState(
  actor: ProjectActor,
  project: ProjectRow,
  expectedVersion: number,
  changeType: string,
  reason: string,
  changes: Partial<ProjectRow>
) {
  const now = new Date();
  return getDb().transaction(tx => {
    const result = tx
      .update(projects)
      .set({
        ...changes,
        version: sql`${projects.version} + 1`,
        memoryRevision: sql`${projects.memoryRevision} + 1`,
        summaryStatus: "stale",
        updatedAt: now,
      })
      .where(
        and(eq(projects.id, project.id), eq(projects.version, expectedVersion))
      )
      .run();
    if (result.changes !== 1) conflict();
    const after = { ...project, ...changes, version: project.version + 1 };
    writeStateHistory(
      tx,
      project.id,
      changeType,
      actor.id,
      project,
      after,
      reason
    );
    writeAudit(
      tx,
      actor.id,
      "project",
      project.id,
      `project.${changeType}`,
      project,
      after
    );
    enqueueDomainEvent(tx, {
      eventType: `project.${changeType}`,
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: { projectId: project.id, reason },
    });
    return after;
  });
}

export async function addProjectMember(
  actor: ProjectActor,
  input: {
    projectId: number;
    userId: number;
    role: Exclude<ProjectMemberRole, "owner">;
    canViewConfidential: boolean;
    expectedProjectVersion: number;
  }
) {
  const project = await manageableProject(actor, input.projectId);
  await approvedUserOrThrow(input.userId);
  if (await getActiveMembership(project.id, input.userId)) {
    throw new TRPCError({ code: "CONFLICT", message: "该用户已经是项目成员" });
  }
  return getDb().transaction(tx => {
    const projectUpdate = tx
      .update(projects)
      .set({ version: sql`${projects.version} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(projects.id, project.id),
          eq(projects.version, input.expectedProjectVersion)
        )
      )
      .run();
    if (projectUpdate.changes !== 1) conflict();
    const member = tx
      .insert(projectMembers)
      .values({
        projectId: project.id,
        userId: input.userId,
        role: input.role,
        canViewConfidential: input.canViewConfidential ? 1 : 0,
        createdBy: actor.id,
      })
      .returning()
      .get();
    writeAudit(
      tx,
      actor.id,
      "project_member",
      member.id,
      "project.member_added",
      null,
      {
        projectId: project.id,
        userId: input.userId,
        role: input.role,
      }
    );
    enqueueDomainEvent(tx, {
      eventType: "project.members.changed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: { projectId: project.id, memberId: member.id, action: "added" },
    });
    return { member, projectVersion: project.version + 1 };
  });
}

export async function updateProjectMember(
  actor: ProjectActor,
  input: {
    projectId: number;
    memberId: number;
    role: Exclude<ProjectMemberRole, "owner">;
    canViewConfidential: boolean;
    expectedProjectVersion: number;
  }
) {
  const project = await manageableProject(actor, input.projectId);
  return getDb().transaction(tx => {
    const member = tx
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.id, input.memberId),
          eq(projectMembers.projectId, project.id),
          sql`${projectMembers.leftAt} IS NULL`
        )
      )
      .limit(1)
      .get();
    if (!member)
      throw new TRPCError({ code: "NOT_FOUND", message: "项目成员不存在" });
    const projectUpdate = tx
      .update(projects)
      .set({ version: sql`${projects.version} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(projects.id, project.id),
          eq(projects.version, input.expectedProjectVersion)
        )
      )
      .run();
    if (projectUpdate.changes !== 1) conflict();
    tx.update(projectMembers)
      .set({
        role: input.role,
        canViewConfidential: input.canViewConfidential ? 1 : 0,
        updatedAt: new Date(),
      })
      .where(eq(projectMembers.id, member.id))
      .run();
    writeAudit(
      tx,
      actor.id,
      "project_member",
      member.id,
      "project.member_updated",
      member,
      {
        ...member,
        role: input.role,
        canViewConfidential: input.canViewConfidential ? 1 : 0,
      }
    );
    enqueueDomainEvent(tx, {
      eventType: "project.members.changed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: {
        projectId: project.id,
        memberId: member.id,
        action: "updated",
      },
    });
    return { success: true as const, projectVersion: project.version + 1 };
  });
}

export async function removeProjectMember(
  actor: ProjectActor,
  input: { projectId: number; memberId: number; expectedProjectVersion: number }
) {
  const project = await manageableProject(actor, input.projectId);
  return getDb().transaction(tx => {
    const member = tx
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.id, input.memberId),
          eq(projectMembers.projectId, project.id),
          sql`${projectMembers.leftAt} IS NULL`
        )
      )
      .limit(1)
      .get();
    if (!member)
      throw new TRPCError({ code: "NOT_FOUND", message: "项目成员不存在" });
    if (member.role === "owner" || member.userId === project.ownerUserId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "不能移除项目负责人",
      });
    }
    const projectUpdate = tx
      .update(projects)
      .set({ version: sql`${projects.version} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(projects.id, project.id),
          eq(projects.version, input.expectedProjectVersion)
        )
      )
      .run();
    if (projectUpdate.changes !== 1) conflict();
    tx.update(projectMembers)
      .set({ leftAt: new Date(), updatedAt: new Date() })
      .where(eq(projectMembers.id, member.id))
      .run();
    writeAudit(
      tx,
      actor.id,
      "project_member",
      member.id,
      "project.member_removed",
      member,
      {
        leftAt: new Date().toISOString(),
      }
    );
    enqueueDomainEvent(tx, {
      eventType: "project.members.changed",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: {
        projectId: project.id,
        memberId: member.id,
        action: "removed",
      },
    });
    return { success: true as const, projectVersion: project.version + 1 };
  });
}
