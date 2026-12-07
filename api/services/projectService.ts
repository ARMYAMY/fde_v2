import { TRPCError } from "@trpc/server";
import { and, desc, eq, like, sql } from "drizzle-orm";
import {
  customerGroups,
  projectMembers,
  projects,
  stages,
  users,
} from "@db/schema";
import { type z } from "zod";
import {
  ProjectCreateSchema,
  type ProjectMemberRole,
} from "@contracts/project";
import { getDb } from "../queries/connection";
import {
  getActiveMembership,
  getProjectRow,
} from "../repositories/projectRepository";
import {
  canManageProject,
  type ProjectActor,
} from "./projectPolicy";
import { enqueueDomainEvent } from "./domainOutbox";
import { conflict, editableProject, notFound } from "../application/project/writeAccess";
import { writeAudit, writeStateHistory } from "../repositories/projectWriteRepository";
import type { ProjectWriteTransaction } from "../repositories/projectWriteRepository";

export { updateProject } from "../application/project/updateProject";

type ProjectRow = typeof projects.$inferSelect;
type ProjectTx = ProjectWriteTransaction;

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
      isBlocked: 0,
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
