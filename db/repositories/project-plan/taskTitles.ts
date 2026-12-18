import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  projectPlanItems,
  projectTaskRequirementLinks,
  requirements,
} from "@db/schema";
import type { AppTransaction } from "../../../api/queries/connection";
import type { TaskTitleMatch } from "../../../contracts/taskTitles";
import { normalizeProjectTitle } from "../../../domain/project/requirementTitles";

// The caller must authorize the project before using these project-scoped rows.
export function findTaskTitles(
  reader: Pick<AppTransaction, "select">,
  projectId: number,
  title: string,
  excludeTaskId?: number
): TaskTitleMatch[] {
  const rows = reader
    .select({
      id: projectPlanItems.id,
      code: projectPlanItems.code,
      title: projectPlanItems.title,
      version: projectPlanItems.version,
    })
    .from(projectPlanItems)
    .where(
      and(
        eq(projectPlanItems.projectId, projectId),
        eq(projectPlanItems.itemType, "task"),
        isNull(projectPlanItems.deletedAt),
        ne(projectPlanItems.status, "cancelled")
      )
    )
    .orderBy(asc(projectPlanItems.id))
    .all()
    .filter(
      row =>
        row.id !== excludeTaskId &&
        normalizeProjectTitle(row.title) === normalizeProjectTitle(title)
    );
  if (!rows.length) return [];
  const links = reader
    .select({
      taskId: projectTaskRequirementLinks.taskId,
      id: requirements.id,
      code: requirements.code,
      title: requirements.title,
    })
    .from(projectTaskRequirementLinks)
    .innerJoin(
      requirements,
      eq(requirements.id, projectTaskRequirementLinks.requirementId)
    )
    .where(
      and(
        eq(projectTaskRequirementLinks.projectId, projectId),
        eq(requirements.projectId, projectId),
        isNull(requirements.deletedAt),
        ne(requirements.status, "rejected"),
        inArray(
          projectTaskRequirementLinks.taskId,
          rows.map(row => row.id)
        )
      )
    )
    .orderBy(asc(requirements.id))
    .all();
  return rows.map(row => ({
    ...row,
    requirements: links
      .filter(link => link.taskId === row.id)
      .map(({ id, code, title }) => ({ id, code, title })),
  }));
}
