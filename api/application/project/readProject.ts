import {
  canEditProject,
  canManageProject,
  type ProjectActor,
} from "../../../domain/project/access";
import {
  getActiveMembership,
  getProjectDisplay,
  getProjectOverviewCounts,
  getProjectRow,
  listApprovedProjectUsers,
  listProjectMembers,
  listProjects,
  listProjectStateHistory,
  type ProjectListInput,
} from "../../repositories/projectRepository";

export function listReadableProjects(actor: ProjectActor, input: ProjectListInput) {
  return listProjects(actor, input);
}

export function listProjectMemberOptions() {
  return listApprovedProjectUsers();
}

/** Load the scoped project before any unscoped member/history/count queries. */
export async function readProjectDetail(actor: ProjectActor, projectId: number) {
  const project = await getProjectRow(actor, projectId);
  if (!project) return null;

  const membership =
    actor.role === "admin"
      ? null
      : await getActiveMembership(projectId, actor.id);
  const [members, history, display] = await Promise.all([
    listProjectMembers(projectId),
    listProjectStateHistory(projectId),
    getProjectDisplay(actor, projectId),
  ]);

  return {
    project,
    customerName: display?.customerName ?? "",
    ownerName: display?.ownerName ?? "",
    stageName: display?.stageName ?? null,
    stageColor: display?.stageColor ?? null,
    members,
    history,
    abilities: {
      canEdit: canEditProject(actor, project, membership),
      canManage: canManageProject(actor, project),
    },
  };
}

export async function readProjectOverview(actor: ProjectActor, projectId: number) {
  const detail = await readProjectDetail(actor, projectId);
  if (!detail) return null;

  const counts = await getProjectOverviewCounts(projectId);
  return { ...detail, counts };
}
