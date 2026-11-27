// Compatibility entry: project access rules have one implementation in domain/.
export {
  buildProjectAbility,
  canReadProject,
  canEditProject,
  canManageProject,
} from "../../domain/project/access";
export type {
  ProjectActor,
  ProjectResource,
  ProjectMembership,
} from "../../domain/project/access";
