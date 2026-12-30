import { TRPCError } from "@trpc/server";
import type { ProjectActor } from "../../../domain/project/access";
import { statusPatch } from "../../../domain/project/overviewChanges";
import type { OverviewPatch, OverviewProject, OverviewStore } from "../../../db/repositories/project/overviewStore";
import { conflict } from "./writeAccess";

type StateChange = { expectedVersion: number; reason: string };
type Stage = { stageType: string } | undefined;

export function requireMatchingStage(stage: Stage, businessType: string) {
  if (!stage) throw new TRPCError({ code: "NOT_FOUND", message: "阶段不存在" });
  if (stage.stageType !== businessType)
    throw new TRPCError({ code: "BAD_REQUEST", message: "阶段类型与商机/项目类型不匹配" });
}

// Workbench and isolated MCP operations share the same state, timeline and
// outbox writes. Authorization stays with the caller for each specific action.
export function saveProjectState(
  store: OverviewStore, actor: ProjectActor, project: OverviewProject,
  { expectedVersion, reason }: StateChange,
  changeType: "stage_changed" | "status_changed" | "blocked_changed" | "converted_to_project" | "archived",
  changes: OverviewPatch
) {
  if (store.update(project.id, expectedVersion, changes, new Date()) !== 1) conflict();
  const after = { ...project, ...changes, version: project.version + 1 };
  store.history(project.id, changeType, actor.id, project, after, reason);
  store.audit(actor.id, "project", project.id, `project.${changeType}`, project, after);
  store.enqueue({
    eventType: `project.${changeType}`, aggregateType: "project",
    aggregateId: project.id, aggregateVersion: after.version,
    payload: { projectId: project.id, reason },
  });
  return after;
}

export function changeStageIn(
  store: OverviewStore, actor: ProjectActor, project: OverviewProject,
  input: StateChange & { stageId: number | null }
) {
  if (input.stageId != null) requireMatchingStage(store.stage(input.stageId), project.businessType);
  return saveProjectState(store, actor, project, input, "stage_changed", { stageId: input.stageId });
}

export function changeStatusIn(
  store: OverviewStore, actor: ProjectActor, project: OverviewProject,
  input: StateChange & { status: "active" | "on_hold" | "completed" }
) {
  if (project.status === "archived")
    throw new TRPCError({ code: "BAD_REQUEST", message: "归档项目不能直接变更状态" });
  if (project.status === input.status) return project;
  return saveProjectState(store, actor, project, input, "status_changed", statusPatch(input.status, new Date()));
}

export function changeBlockedIn(
  store: OverviewStore, actor: ProjectActor, project: OverviewProject,
  input: StateChange & { blocked: boolean }
) {
  if (input.blocked && project.status !== "active")
    throw new TRPCError({ code: "BAD_REQUEST", message: "只有进行中的项目可以标记为受阻" });
  if (project.version !== input.expectedVersion) conflict();
  if (project.isBlocked === Number(input.blocked)) return project;
  return saveProjectState(store, actor, project, input, "blocked_changed", { isBlocked: Number(input.blocked) });
}
