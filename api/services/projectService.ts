import { insertProject } from "@db/repositories/project/insertProject";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import {
  customerGroups,
  projectMembers,
  projects,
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
import { writeAudit } from "../repositories/projectWriteRepository";
import { overviewStage, overviewTransaction } from "@db/repositories/project/overviewStore";
import {
  changeStageIn, changeStatusIn, requireMatchingStage, saveProjectState,
} from "../application/project/overviewChanges";

export { updateProject } from "../application/project/updateProject";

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
    requireMatchingStage(overviewStage(input.stageId), input.businessType);
  const group = await getDb()
    .select({ id: customerGroups.id })
    .from(customerGroups)
    .where(eq(customerGroups.id, input.customerGroupId))
    .limit(1);
  if (!group[0])
    throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });

  return getDb().transaction(tx => insertProject(tx, actor, input));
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
  return overviewTransaction(store => changeStageIn(store, actor, project, input));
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
  return overviewTransaction(store =>
    saveProjectState(store, actor, project, input, "converted_to_project", { businessType: "project" })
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
  return overviewTransaction(store =>
    saveProjectState(store, actor, project, input, "archived", { status: "archived" })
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
  return overviewTransaction(store => changeStatusIn(store, actor, project, input));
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
