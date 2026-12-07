import type { projectPlanItems, projects } from "@db/schema";
import {
  assignTaskRequirement,
  unlinkHistoricalRequirement,
} from "../../../db/repositories/project-plan/taskRequirement";
import {
  database,
  writeMemoryChange,
} from "../../services/projectMemoryAccess";

export function changeTaskRequirement(
  project: typeof projects.$inferSelect,
  task: typeof projectPlanItems.$inferSelect,
  actorId: number,
  input: { requirementId: number; previousRequirementId?: number },
  operation: "link" | "unlink"
) {
  return database().transaction(
    tx => {
      const target = { taskId: task.id, projectId: project.id };
      const changed =
        operation === "link"
          ? assignTaskRequirement(tx, target, [input.requirementId], actorId, {
              ...input,
              requireConfirmed: true,
            })
          : unlinkHistoricalRequirement(tx, target, input.requirementId);
      if (changed)
        writeMemoryChange(tx, {
          project,
          actorId,
          entityType: "project_plan_item",
          entityId: task.id,
          eventType: "project_state",
          action:
            operation === "link"
              ? "project_plan.requirement_linked"
              : "project_plan.requirement_unlinked",
          importance: "detail",
          title: `更新任务所属需求：${task.code}`,
          uniqueKey: `project_plan:${task.id}:requirement:${operation}:v${project.version}`,
          beforeJson: {
            requirementId:
              operation === "unlink"
                ? input.requirementId
                : (input.previousRequirementId ?? null),
          },
          afterJson: {
            [operation === "link" ? "requirementId" : "removedRequirementId"]:
              input.requirementId,
          },
        });
      return changed;
    },
    { behavior: "immediate" }
  );
}
