import type { AccessSearchInput, AccessTarget } from "@contracts/accessSearch";
import { customerMatches, projectByExactCode } from "../../../db/repositories/access/search";
import { projectDiscovery } from "../../../domain/access/projectDiscovery";
import type { ProjectActor } from "../../../domain/project/access";
import { canWriteMaster } from "../../services/customerMaster";
import { getDb } from "../../queries/connection";

export function searchAccessTargets(actor: ProjectActor, input: AccessSearchInput): {
  items: AccessTarget[];
  nextCursor: number | null;
} {
  if (input.objectType === "project") {
    const project = projectByExactCode(input.keyword, actor.id);
    if (!project || project.id <= (input.cursor ?? 0)) return { items: [], nextCursor: null };
    const access = projectDiscovery(actor, project, project.membership);
    if (!access) return { items: [], nextCursor: null };
    const { id, code, name } = project;
    return { items: [{ objectType: "project", id, code, name, ...access }], nextCursor: null };
  }

  const rows = customerMatches(input);
  const items = rows.slice(0, input.limit).map(({ id, name, industry, followerId }) => ({
    objectType: "customer" as const, id, name, industry,
    // #168 will also account for independent read-only grants.
    canApply: !canWriteMaster(actor, id, followerId, getDb()),
  }));
  return { items, nextCursor: rows.length > input.limit ? items[items.length - 1].id : null };
}
