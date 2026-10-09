export type ProjectActor = { id: number; role: string };
export type ProjectResource = {
  ownerUserId: number;
  accessLevel: string;
};
export type ProjectMembership = {
  role: string;
  canViewConfidential: number;
} | null;

export function canReadProject(
  actor: ProjectActor,
  project: ProjectResource,
  membership: ProjectMembership
) {
  if (actor.role === "admin") return true;
  if (project.accessLevel === "internal") return true;
  if (!membership) return false;
  if (project.accessLevel === "restricted") return true;
  return (
    project.ownerUserId === actor.id ||
    membership.role === "owner" ||
    membership.canViewConfidential === 1
  );
}

export function canEditProject(
  actor: ProjectActor,
  project: ProjectResource,
  membership: ProjectMembership
) {
  if (actor.role === "admin") return true;
  if (!canReadProject(actor, project, membership) || !membership) return false;
  return membership.role !== "observer";
}

export function canManageProject(actor: ProjectActor, project: ProjectResource) {
  return actor.role === "admin" || project.ownerUserId === actor.id;
}

