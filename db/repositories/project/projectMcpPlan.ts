import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { ProjectActor } from "../../../domain/project/access";
import { getDb } from "../../../api/queries/connection";
import { projectScope } from "../../../api/repositories/accessScope";
import {
  projectPlanItems as item, projects, projectTaskRequirementLinks as link, requirements, stages,
} from "../../schema";

// A single read snapshot for both authorization and the complete graph. Never
// page through list_project_tasks or fetch a separate plan for each requirement.
export function readProjectMcpPlan(actor: ProjectActor, projectId: number) {
  return getDb().transaction(tx => {
    const project = tx.select({
      projectId: projects.id, stageId: projects.stageId, stageName: stages.name,
      status: projects.status, isBlocked: projects.isBlocked,
    }).from(projects)
      .leftJoin(stages, eq(stages.id, projects.stageId))
      .where(and(eq(projects.id, projectId), projectScope(actor))).get();
    if (!project) return null;

    const visibleRequirement = and(eq(requirements.projectId, projectId), isNull(requirements.deletedAt));
    const visibleItem = and(eq(item.projectId, projectId), isNull(item.deletedAt));
    const rows = tx.select({
      id: requirements.id, code: requirements.code, title: requirements.title, stage: requirements.stage,
    }).from(requirements).where(visibleRequirement).orderBy(asc(requirements.id)).all();
    const items = tx.select({
      id: item.id, itemType: item.itemType, parentId: item.parentId, code: item.code, title: item.title,
      status: item.status, progress: item.progress, ownerUserId: item.ownerUserId,
      plannedStartDate: item.plannedStartDate, plannedEndDate: item.plannedEndDate,
    }).from(item).where(and(visibleItem, inArray(item.itemType, ["phase", "task"])))
      .orderBy(asc(item.sortOrder), asc(item.id)).all();
    const links = tx.select({ requirementId: link.requirementId, taskId: link.taskId }).from(link)
      .innerJoin(requirements, and(eq(requirements.id, link.requirementId), visibleRequirement))
      .innerJoin(item, and(eq(item.id, link.taskId), visibleItem, eq(item.itemType, "task")))
      .where(eq(link.projectId, projectId)).orderBy(asc(link.taskId)).all();
    return { project, requirements: rows, items, links };
  });
}
