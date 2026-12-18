import { canReadProject, type ProjectActor, type ProjectMembership, type ProjectResource } from "../project/access";

// Discovery never grants access. A current clearance can itself already supply read access.
export function projectDiscovery(actor: ProjectActor, project: ProjectResource, member: ProjectMembership) {
  if (project.accessLevel === "confidential" && member?.canViewConfidential !== 1) return null;
  if (project.accessLevel !== "restricted" && project.accessLevel !== "confidential") return null;
  return { canApply: !canReadProject(actor, project, member) };
}
