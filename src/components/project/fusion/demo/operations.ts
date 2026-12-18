import { riskCounts } from "../../../../../domain/project/riskStatus";
import { sampleTaskTitleCheck } from "./taskTitles";
import seed from "./sample-project.json";
import { readBrowserData, type BrowserData } from "./data";
import { browserProjectId } from "./enabled";
import { mutateRisk } from "./riskMutations";
import { readSampleRiskPeople, assignSampleRiskPeople } from "./riskPeople";
import { mutatePlan, sampleDeletionPreview, sampleTaskDeletionPreview } from "./planMutations";
import { mutateProjectLocalBatch } from "../localState";
import { duplicateRequirementCodes } from "../../../../../domain/project/requirementTitles";
import { defaultRiskOwner } from "../../../../../domain/project/riskEditing";

function overview(state: BrowserData) {
  const tasks = [
    ...state.plan.phases.flatMap(p => p.tasks),
    ...state.plan.unassignedTasks,
  ].filter(task => !task.deletedAt);
  return {
    ...state.detail,
    counts: {
      actionItems: { total: 0, open: 0 },
      projectTasks: {
        total: tasks.length,
        open: tasks.filter(t => !["done", "cancelled"].includes(t.status))
          .length,
        inProgress: tasks.filter(t => t.status === "in_progress").length,
        blocked: tasks.filter(t => t.status === "blocked").length,
        unassigned: tasks.filter(t => !t.ownerUserId).length,
      },
      milestones: { total: 0, upcoming: 0 },
      weeklyProgress: 0,
      pendingAiCandidates: 0,
      openRisks: riskCounts(state.risks).unclosed,
    },
  };
}
function read(state: BrowserData, path: string, input: Record<string, unknown>, userId: number) {
  switch (path) {
    case "project.get":
      return state.detail;
    case "project.getOverview":
      return overview(state);
    case "projectPlan.checkTaskTitle":
      if (!state.detail.abilities.canEdit) throw Error("当前项目只读");
      return sampleTaskTitleCheck([...state.plan.phases.flatMap(p => p.tasks), ...state.plan.unassignedTasks],
        String(input.title ?? ""), typeof input.excludeTaskId === "number" ? input.excludeTaskId : undefined);
    case "projectPlan.list":
      return { ...state.plan,
        phases: state.plan.phases.map(phase => ({ ...phase, tasks: phase.tasks.filter(task => !task.deletedAt) })),
        unassignedTasks: state.plan.unassignedTasks.filter(task => !task.deletedAt),
      };
    case "requirement.list":
      return state.requirements.filter(req => !req.deletedAt);
    case "projectPlan.previewDeleteTask":
      return sampleTaskDeletionPreview(state, Number(input.taskId));
    case "requirement.previewDelete":
      return sampleDeletionPreview(state, Number(input.requirementId));
    case "requirement.duplicateTitleCodes":
      if (!state.detail.abilities.canEdit) throw Error("当前项目只读");
      return duplicateRequirementCodes(
        state.requirements.filter(req => !req.deletedAt),
        String(input.title ?? ""),
        typeof input.excludeRequirementId === "number" ? input.excludeRequirementId : undefined
      );
    case "projectRisk.list":
      return state.risks;
    case "projectRisk.people":
      return readSampleRiskPeople(state);
    case "projectRisk.createDefaults":
      if (!state.detail.abilities.canEdit) throw Error("当前项目只读");
      // Sample members are synthetic active accounts; never query real users.
      return { ownerUserId: defaultRiskOwner(userId, state.detail.project.ownerUserId, state.detail.members),
        expectedProjectVersion: state.detail.project.version };
    case "projectMemory.listSources":
      return { items: [], canReadRaw: true, nextCursor: undefined };
    case "githubIntegration.listRepositories":
      return [];
    case "projectMemory.aiReviewQueue":
      return {
        items: [],
        counts: {},
        total: 0,
        nextCursor: undefined,
        scope: "all",
        latestRunId: null,
        runs: [],
        latestPending: 0,
        historicalPending: 0,
        processedTotal: 0,
      };
    default:
      throw Error("样例未提供此项查询");
  }
}
function write(
  state: BrowserData,
  path: string,
  input: Record<string, unknown>,
  actorId: number
) {
  const { detail } = state,
    p = detail.project;
  const version =
    input.expectedProjectVersion ??
    (["project.changeStatus", "project.changeStage", "project.update"].includes(
      path
    )
      ? input.expectedVersion
      : undefined);
  if (version !== undefined && version !== p.version)
    throw Error("项目已更新，请刷新后重试");
  const planning = mutatePlan(state, path, input, actorId);
  if (planning.handled) return planning.result;
  const risk = mutateRisk(state, path, input);
  if (path === "projectRisk.assignPeople") return assignSampleRiskPeople(state, input);
  if (risk.handled) return risk.result;
  switch (path) {
    case "project.update":
      for (const key of ["background", "objective", "scope"] as const) {
        if (key in input)
          p[key] = input[key] === null ? null : String(input[key]);
      }
      break;
    case "project.changeStatus":
      if (
        input.status !== "active" &&
        input.status !== "completed" &&
        input.status !== "on_hold"
      )
        throw Error("项目状态无效");
      p.status = input.status;
      break;
    default:
      throw Error("该操作未在浏览器样例中实现");
  }
  return { ok: true };
}

export function runBrowserOperation(
  path: string,
  input: Record<string, unknown>,
  mutation: boolean
) {
  const uid = Number(
    JSON.parse(localStorage.getItem("ai_fde_user") || "null")?.id
  );
  const state = readBrowserData(uid, seed);
  if ((["requirement.previewDelete", "requirement.deleteWithTasks", "projectPlan.previewDeleteTask", "projectPlan.deleteTask"].includes(path)) && !state.detail.abilities.canManage)
    throw Error("只有项目负责人或系统管理员可以删除需求");
  if (!mutation) return read(state, path, input, uid);
  if (!state.detail.abilities.canEdit) throw Error("当前项目只读");
  const result = write(state, path, input, uid);
  if (path === "requirement.deleteWithTasks" && (result as { status: string }).status !== "deleted") return result;
  state.detail.project.version++;
  state.detail.project.updatedAt = new Date();
  mutateProjectLocalBatch(uid, browserProjectId, { browserData: state });
  return result;
}
