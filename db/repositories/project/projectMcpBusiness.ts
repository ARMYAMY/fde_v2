import { and, asc, desc, eq, exists, gt, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import {
  unfinishedStatuses, type ListMyTasksInput, type ListProjectRequirementsInput, type ListProjectRisksInput,
} from "@contracts/projectMcpBusiness";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import type { ProjectActor } from "../../../domain/project/access";
import { readTaskCollaborators } from "../project-plan/taskPeople";
import { readRiskCollaborators } from "../project-risk/riskPeople";
import {
  projectMembers, projectPlanItems as task, projectRisks as risk, projects,
  projectTaskCollaborators as collaborator, projectTaskRequirementLinks as link,
  requirements as requirement, users,
} from "../../schema";

function page<T extends { id: number }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
}

function visible(tx: AppTransaction, actor: ProjectActor, id: number) {
  return tx.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.id, id), projectScope(actor))).get();
}

const ownerName = sql<string | null>`coalesce(nullif(${users.displayName}, ''), ${users.username})`;
const taskSummary = { id: task.id, code: task.code, title: task.title, status: task.status };
const taskDetails = {
  ...taskSummary, ownerUserId: task.ownerUserId, ownerName,
  plannedStartDate: task.plannedStartDate, plannedEndDate: task.plannedEndDate,
  blockerNote: task.blockerNote, notes: task.notes,
};
const activeTask = and(eq(task.itemType, "task"), isNull(task.deletedAt));

function taskRelations(tx: AppTransaction, ids: number[]) {
  // The page already passed projectScope. Pin both ends of each historic link
  // to its task's project even if the caller can also read the other project.
  const links = tx.select({
    taskId: task.id, id: requirement.id, code: requirement.code, title: requirement.title,
  }).from(task)
    .innerJoin(link, and(eq(link.taskId, task.id), eq(link.projectId, task.projectId)))
    .innerJoin(requirement, and(eq(requirement.id, link.requirementId), eq(requirement.projectId, task.projectId)))
    .where(and(inArray(task.id, ids), isNull(requirement.deletedAt)))
    .orderBy(asc(requirement.code)).all();
  const collaborators = tx.select({
    taskId: task.id, userId: users.id, username: users.username, displayName: users.displayName,
  }).from(task)
    .innerJoin(collaborator, and(eq(collaborator.taskId, task.id), eq(collaborator.projectId, task.projectId)))
    .innerJoin(users, eq(users.id, collaborator.userId))
    .where(inArray(task.id, ids)).orderBy(asc(users.id)).all();
  return { links, collaborators };
}

export function readMyTasks(actor: ProjectActor, input: ListMyTasksInput, today: string) {
  const { projectId, status, dueFrom, dueTo, cursor, limit } = input;
  return getDb().transaction(tx => {
    if (projectId !== undefined && !visible(tx, actor, projectId)) return null;

    // Internal visibility and an approved read grant do not restore a former
    // member's assignment. EXISTS also keeps multi-role rows out of pagination.
    const member = exists(tx.select({ id: projectMembers.id }).from(projectMembers).where(and(
      eq(projectMembers.projectId, task.projectId), eq(projectMembers.userId, actor.id), isNull(projectMembers.leftAt)
    )));
    const helping = exists(tx.select({ id: collaborator.taskId }).from(collaborator).where(and(
      eq(collaborator.taskId, task.id), eq(collaborator.projectId, task.projectId), eq(collaborator.userId, actor.id)
    )));
    // Match the workbench overdue flag even for legacy, non-terminal statuses.
    const state = status === "overdue"
      ? and(notInArray(task.status, ["done", "cancelled"]), lt(task.plannedEndDate, today))
      : status === "unfinished" ? inArray(task.status, [...unfinishedStatuses])
      : status === undefined ? ne(task.status, "cancelled") : eq(task.status, status);
    const rows = tx.select({
      ...taskDetails, project: { id: projects.id, code: projects.code, name: projects.name },
    }).from(task)
      .innerJoin(projects, eq(projects.id, task.projectId))
      .leftJoin(users, eq(users.id, task.ownerUserId))
      .where(and(
        activeTask, projectScope(actor), member, or(eq(task.ownerUserId, actor.id), helping),
        projectId === undefined ? undefined : eq(task.projectId, projectId),
        state,
        status === "overdue" || dueTo ? gt(task.plannedEndDate, "") : undefined,
        dueFrom ? gte(task.plannedEndDate, dueFrom) : undefined,
        dueTo ? lte(task.plannedEndDate, dueTo) : undefined,
        cursor === undefined ? undefined : lt(task.id, cursor)
      )).orderBy(desc(task.id)).limit(limit + 1).all();
    const result = page(rows, limit);
    return { ...result, ...taskRelations(tx, result.items.map(row => row.id)) };
  });
}

export function readProjectRequirements(actor: ProjectActor, input: ListProjectRequirementsInput) {
  const { projectId, requirementId, stage, search, cursor, limit, taskLimit, taskCursor } = input;
  return getDb().transaction(tx => {
    if (!visible(tx, actor, projectId)) return null;
    const rows = tx.select({
      id: requirement.id, code: requirement.code, title: requirement.title, stage: requirement.stage,
    }).from(requirement).where(and(
      eq(requirement.projectId, projectId), isNull(requirement.deletedAt),
      requirementId === undefined ? undefined : eq(requirement.id, requirementId),
      stage === undefined ? undefined : eq(requirement.stage, stage),
      search === undefined ? undefined : sql`instr(lower(${requirement.title}), lower(${search})) > 0`,
      cursor === undefined ? undefined : lt(requirement.id, cursor)
    )).orderBy(desc(requirement.id)).limit(limit + 1).all();
    const result = page(rows, limit);
    // Completion needs all effective task states, including those past the
    // detail cursor. Only read notes and people for one requested detail page.
    const links = tx.select({ requirementId: link.requirementId, ...taskSummary }).from(link)
      .innerJoin(task, and(eq(task.id, link.taskId), eq(task.projectId, link.projectId)))
      .where(and(
        eq(link.projectId, projectId), inArray(link.requirementId, result.items.map(row => row.id)), activeTask
      )).orderBy(desc(task.id)).all();
    const items = result.items.map(row => {
      const tasks = links.filter(item => item.requirementId === row.id);
      const shown = page(taskCursor === undefined ? tasks : tasks.filter(t => t.id < taskCursor), taskLimit);
      return { ...row, tasks, shown };
    });

    const ids = requirementId === undefined ? [] : items.flatMap(row => row.shown.items.map(t => t.id));
    const details = ids.length ? tx.select(taskDetails).from(task)
      .leftJoin(users, eq(users.id, task.ownerUserId))
      .where(and(eq(task.projectId, projectId), inArray(task.id, ids), activeTask))
      .orderBy(desc(task.id)).all() : [];
    const collaborators = ids.length ? readTaskCollaborators(tx, projectId, ids) : [];
    return { items, nextCursor: result.nextCursor, details, collaborators };
  });
}

export function readProjectRisks(actor: ProjectActor, input: ListProjectRisksInput) {
  const { projectId, likelihood, status, ownerUserId, cursor, limit } = input;
  return getDb().transaction(tx => {
    if (!visible(tx, actor, projectId)) return null;
    const effective = and(eq(risk.projectId, projectId), isNull(risk.deletedAt));
    const states = tx.select({ status: risk.status }).from(risk).where(effective).all();
    const rows = tx.select({
      id: risk.id, code: risk.code, description: risk.description, likelihood: risk.likelihood,
      ownerUserId: risk.ownerUserId, ownerName, status: risk.status, mitigation: risk.mitigation,
    }).from(risk).leftJoin(users, eq(users.id, risk.ownerUserId))
      .where(and(
        effective, likelihood === undefined ? undefined : eq(risk.likelihood, likelihood),
        status === "unclosed" ? ne(risk.status, "closed") : status === undefined ? undefined : eq(risk.status, status),
        ownerUserId === undefined ? undefined : eq(risk.ownerUserId, ownerUserId),
        cursor === undefined ? undefined : lt(risk.id, cursor)
      )).orderBy(desc(risk.id)).limit(limit + 1).all();
    return { ...page(rows, limit), states, collaborators: readRiskCollaborators(tx, projectId) };
  });
}
