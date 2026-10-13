import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import {
  actionItems,
  customerGroups,
  milestones,
  projectAiCandidates,
  projectMembers,
  projectPlanItems,
  projectRisks,
  projects,
  projectStateHistory,
  stages,
  users,
  weeklyProgress,
} from "@db/schema";
import { getDb } from "../queries/connection";
import type { ProjectActor } from "../services/projectPolicy";

export type ProjectListInput = {
  cursor?: number;
  limit: number;
  customerGroupId?: number;
  businessType?: "opportunity" | "project";
  status?: "active" | "on_hold" | "completed" | "archived";
  ownerUserId?: number;
  search?: string;
};

function projectScope(actor: ProjectActor): SQL | undefined {
  if (actor.role === "admin") return undefined;
  return sql`(
    ${projects.accessLevel} = 'internal'
    OR EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.project_id = ${projects.id}
        AND pm.user_id = ${actor.id}
        AND pm.left_at IS NULL
        AND (
          ${projects.accessLevel} <> 'confidential'
          OR pm.role = 'owner'
          OR pm.can_view_confidential = 1
        )
    )
  )`;
}

export async function listProjects(
  actor: ProjectActor,
  input: ProjectListInput
) {
  const filters: SQL[] = [];
  const scope = projectScope(actor);
  if (scope) filters.push(scope);
  if (input.cursor != null) filters.push(lt(projects.id, input.cursor));
  if (input.customerGroupId != null)
    filters.push(eq(projects.customerGroupId, input.customerGroupId));
  if (input.businessType != null)
    filters.push(eq(projects.businessType, input.businessType));
  if (input.status != null) filters.push(eq(projects.status, input.status));
  if (input.ownerUserId != null)
    filters.push(eq(projects.ownerUserId, input.ownerUserId));
  if (input.search?.trim()) {
    const pattern = `%${input.search.trim()}%`;
    filters.push(
      or(
        sql`${projects.name} LIKE ${pattern}`,
        sql`${projects.code} LIKE ${pattern}`,
        sql`${customerGroups.name} LIKE ${pattern}`
      )!
    );
  }

  const rows = await getDb()
    .select({
      project: projects,
      customerName: customerGroups.name,
      ownerUsername: users.username,
      ownerDisplayName: users.displayName,
      nextAction: sql<string | null>`(
        SELECT ai.content FROM action_items ai
        WHERE ai.project_id = ${projects.id}
          AND ai.status IN ('open','in_progress')
        ORDER BY (ai.due_date IS NULL), ai.due_date, ai.id
        LIMIT 1
      )`,
    })
    .from(projects)
    .innerJoin(customerGroups, eq(customerGroups.id, projects.customerGroupId))
    .innerJoin(users, eq(users.id, projects.ownerUserId))
    .where(filters.length > 0 ? and(...filters) : undefined)
    .orderBy(desc(projects.id))
    .limit(input.limit + 1);
  const hasMore = rows.length > input.limit;
  const items = rows.slice(0, input.limit).map(row => ({
    ...row.project,
    customerName: row.customerName,
    ownerName: row.ownerDisplayName || row.ownerUsername,
    nextAction: row.nextAction,
  }));
  return { items, nextCursor: hasMore ? items.at(-1)?.id : undefined };
}

export async function getProjectRow(actor: ProjectActor, projectId: number) {
  const scope = projectScope(actor);
  const rows = await getDb()
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), ...(scope ? [scope] : [])))
    .limit(1);
  return rows[0] ?? null;
}

export async function getProjectDisplay(
  actor: ProjectActor,
  projectId: number
) {
  const scope = projectScope(actor);
  const rows = await getDb()
    .select({
      customerName: customerGroups.name,
      ownerUsername: users.username,
      ownerDisplayName: users.displayName,
      stageName: stages.name,
      stageColor: stages.color,
    })
    .from(projects)
    .innerJoin(customerGroups, eq(customerGroups.id, projects.customerGroupId))
    .innerJoin(users, eq(users.id, projects.ownerUserId))
    .leftJoin(stages, eq(stages.id, projects.stageId))
    .where(and(eq(projects.id, projectId), ...(scope ? [scope] : [])))
    .limit(1);
  return rows[0]
    ? {
        customerName: rows[0].customerName,
        ownerName: rows[0].ownerDisplayName || rows[0].ownerUsername,
        stageName: rows[0].stageName,
        stageColor: rows[0].stageColor,
      }
    : null;
}

export async function getActiveMembership(projectId: number, userId: number) {
  const rows = await getDb()
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        sql`${projectMembers.leftAt} IS NULL`
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listProjectMembers(projectId: number) {
  return getDb()
    .select({
      id: projectMembers.id,
      projectId: projectMembers.projectId,
      userId: projectMembers.userId,
      role: projectMembers.role,
      canViewConfidential: projectMembers.canViewConfidential,
      joinedAt: projectMembers.joinedAt,
      username: users.username,
      displayName: users.displayName,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        sql`${projectMembers.leftAt} IS NULL`
      )
    )
    .orderBy(projectMembers.id);
}

export async function listApprovedProjectUsers() {
  return getDb()
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
    })
    .from(users)
    .where(eq(users.status, "approved"))
    .orderBy(users.displayName, users.username);
}

export async function listProjectStateHistory(projectId: number, limit = 50) {
  return getDb()
    .select()
    .from(projectStateHistory)
    .where(eq(projectStateHistory.projectId, projectId))
    .orderBy(desc(projectStateHistory.id))
    .limit(limit);
}

export async function getProjectOverviewCounts(projectId: number) {
  const [
    taskRows,
    planTaskRows,
    milestoneRows,
    progressRows,
    candidateRows,
    riskRows,
  ] =
    await Promise.all([
      getDb()
        .select({
          total: sql<number>`count(*)`,
          open: sql<number>`sum(case when ${actionItems.status} in ('open', 'in_progress') then 1 else 0 end)`,
        })
        .from(actionItems)
        .where(eq(actionItems.projectId, projectId)),
      getDb()
        .select({
          total: sql<number>`sum(case when ${projectPlanItems.itemType} = 'task' then 1 else 0 end)`,
          open: sql<number>`sum(case when ${projectPlanItems.itemType} = 'task' and ${projectPlanItems.status} in ('not_started','in_progress','blocked') then 1 else 0 end)`,
          inProgress: sql<number>`sum(case when ${projectPlanItems.itemType} = 'task' and ${projectPlanItems.status} = 'in_progress' then 1 else 0 end)`,
          blocked: sql<number>`sum(case when ${projectPlanItems.itemType} = 'task' and ${projectPlanItems.status} = 'blocked' then 1 else 0 end)`,
          unassigned: sql<number>`sum(case when ${projectPlanItems.itemType} = 'task' and ${projectPlanItems.ownerUserId} is null and ${projectPlanItems.status} not in ('done','cancelled') then 1 else 0 end)`,
        })
        .from(projectPlanItems)
        .where(eq(projectPlanItems.projectId, projectId)),
      getDb()
        .select({
          total: sql<number>`count(*)`,
          upcoming: sql<number>`sum(case when ${milestones.status} = 'upcoming' then 1 else 0 end)`,
        })
        .from(milestones)
        .where(eq(milestones.projectId, projectId)),
      getDb()
        .select({ total: sql<number>`count(*)` })
        .from(weeklyProgress)
        .where(eq(weeklyProgress.projectId, projectId)),
      getDb()
        .select({ pending: sql<number>`count(*)` })
        .from(projectAiCandidates)
        .where(
          and(
            eq(projectAiCandidates.projectId, projectId),
            eq(projectAiCandidates.status, "pending")
          )
        ),
      getDb()
        .select({
          open: sql<number>`sum(case when ${projectRisks.status} <> 'closed' then 1 else 0 end)`,
        })
        .from(projectRisks)
        .where(eq(projectRisks.projectId, projectId)),
    ]);
  return {
    actionItems: {
      total: taskRows[0]?.total ?? 0,
      open: taskRows[0]?.open ?? 0,
    },
    projectTasks: {
      total: planTaskRows[0]?.total ?? 0,
      open: planTaskRows[0]?.open ?? 0,
      inProgress: planTaskRows[0]?.inProgress ?? 0,
      blocked: planTaskRows[0]?.blocked ?? 0,
      unassigned: planTaskRows[0]?.unassigned ?? 0,
    },
    milestones: {
      total: milestoneRows[0]?.total ?? 0,
      upcoming: milestoneRows[0]?.upcoming ?? 0,
    },
    weeklyProgress: progressRows[0]?.total ?? 0,
    pendingAiCandidates: candidateRows[0]?.pending ?? 0,
    openRisks: riskRows[0]?.open ?? 0,
  };
}

export { projectScope };
