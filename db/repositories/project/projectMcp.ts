import { and, asc, desc, eq, exists, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { ListProjectsInput, ListProjectTasksInput } from "@contracts/projectMcp";
import type { ProjectActor } from "../../../domain/project/access";
import { getDb } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import { readTaskCollaborators } from "../project-plan/taskPeople";
import {
  projectMembers, projectPlanItems as task, projects, projectTaskRequirementLinks as link,
  requirements, stages, users,
} from "../../schema";

function page<T extends { id: number }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
}

export function readMcpProjects(actor: ProjectActor, input: ListProjectsInput) {
  return getDb().transaction(tx => {
    const mine = or(
      eq(projects.ownerUserId, actor.id),
      exists(tx.select({ id: projectMembers.id }).from(projectMembers).where(and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, actor.id),
        isNull(projectMembers.leftAt)
      )))
    );
    // Match literal substrings, including % and _, only in the two catalog fields.
    const search = input.search === undefined ? undefined : or(
      sql`instr(lower(${projects.name}), lower(${input.search})) > 0`,
      sql`instr(lower(${projects.code}), lower(${input.search})) > 0`
    );
    const rows = tx.select({
      id: projects.id, code: projects.code, name: projects.name,
      stageId: projects.stageId, stageName: stages.name,
      status: projects.status, isBlocked: projects.isBlocked,
      ownerUserId: projects.ownerUserId,
      ownerName: sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.username})`,
    }).from(projects)
      .innerJoin(users, eq(users.id, projects.ownerUserId))
      .leftJoin(stages, eq(stages.id, projects.stageId))
      .where(and(
        projectScope(actor),
        input.scope === "mine" ? mine : undefined,
        search,
        input.cursor === undefined ? undefined : lt(projects.id, input.cursor)
      ))
      .orderBy(desc(projects.id)).limit(input.limit + 1).all();

    const result = page(rows, input.limit);
    const members = tx.select({
      projectId: projectMembers.projectId, userId: projectMembers.userId,
      username: users.username, displayName: users.displayName,
    }).from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(and(
        inArray(projectMembers.projectId, result.items.map(item => item.id)),
        isNull(projectMembers.leftAt)
      )).orderBy(asc(projectMembers.id)).all();
    return { ...result, members };
  });
}

export function readMcpTasks(actor: ProjectActor, input: ListProjectTasksInput) {
  const { projectId, status, cursor, limit } = input;
  return getDb().transaction(tx => {
    // Scope the parent and read the entire page in the same SQLite snapshot.
    const project = tx.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, projectId), projectScope(actor))).get();
    if (!project) return null;

    const rows = tx.select({
      id: task.id, code: task.code, title: task.title, status: task.status,
      ownerUserId: task.ownerUserId,
      ownerName: sql<string | null>`coalesce(nullif(${users.displayName}, ''), ${users.username})`,
      plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
      blockerNote: task.blockerNote, notes: task.notes,
    }).from(task)
      .leftJoin(users, eq(users.id, task.ownerUserId))
      .where(and(
        eq(task.projectId, projectId), eq(task.itemType, "task"), isNull(task.deletedAt),
        status === undefined ? undefined : eq(task.status, status),
        cursor === undefined ? undefined : lt(task.id, cursor)
      )).orderBy(desc(task.id)).limit(limit + 1).all();

    const result = page(rows, limit);
    const ids = result.items.map(item => item.id);
    const links = tx.select({
      taskId: link.taskId, id: requirements.id, code: requirements.code, title: requirements.title,
    }).from(link)
      .innerJoin(requirements, eq(requirements.id, link.requirementId))
      .where(and(
        eq(link.projectId, projectId), inArray(link.taskId, ids),
        eq(requirements.projectId, projectId), isNull(requirements.deletedAt)
      )).orderBy(asc(requirements.code)).all();
    return { ...result, links, collaborators: readTaskCollaborators(tx, projectId, ids) };
  });
}
