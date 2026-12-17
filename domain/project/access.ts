import { AbilityBuilder, createMongoAbility, type MongoAbility } from "@casl/ability";

export type ProjectActor = { id: number; role: string };
export type ProjectResource = {
  ownerUserId: number;
  accessLevel: string;
  // Only hydrated by the server, for this object and reader. Never a membership.
  approvedReaderId?: number;
};
export type ProjectMembership = {
  role: string;
  canViewConfidential: number;
} | null;

type ProjectAction = "read" | "edit" | "manage";
type ProjectAbility = MongoAbility<[ProjectAction, "Project"]>;

export function buildProjectAbility(
  actor: ProjectActor,
  project: ProjectResource,
  membership: ProjectMembership
): ProjectAbility {
  const { can, build } = new AbilityBuilder<ProjectAbility>(createMongoAbility);
  if (actor.role === "admin") {
    can("manage", "Project");
    can("edit", "Project");
    can("read", "Project");
    return build();
  }

  const isOwner = project.ownerUserId === actor.id || membership?.role === "owner";
  const canRead =
    project.accessLevel === "internal" ||
    (project.accessLevel === "restricted" && (membership !== null || project.approvedReaderId === actor.id)) ||
    (project.accessLevel === "confidential" &&
      (isOwner || membership?.canViewConfidential === 1));
  if (canRead) can("read", "Project");
  if (canRead && membership && membership.role !== "observer") can("edit", "Project");
  if (project.ownerUserId === actor.id) can("manage", "Project");
  return build();
}

export function canReadProject(
  actor: ProjectActor,
  project: ProjectResource,
  membership: ProjectMembership
) {
  return buildProjectAbility(actor, project, membership).can("read", "Project");
}

export function canEditProject(
  actor: ProjectActor,
  project: ProjectResource,
  membership: ProjectMembership
) {
  return buildProjectAbility(actor, project, membership).can("edit", "Project");
}

export function canManageProject(actor: ProjectActor, project: ProjectResource) {
  return buildProjectAbility(actor, project, null).can("manage", "Project");
}
