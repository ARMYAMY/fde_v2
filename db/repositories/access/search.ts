import { availableObject, hasProjectGrant } from "./grants";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { AccessSearchInput } from "@contracts/accessSearch";
import { normalizeCustomerGroupName } from "../../customerGroupIdentity";
import { customerGroups, customerMasterProfiles, customers, projectMembers, projects } from "../../schema";
import { linkLegacyCustomerVisits } from "../customer/masterRead";
import { getDb } from "../../../api/queries/connection";

export function customerMatches({ keyword, cursor, limit }: AccessSearchInput) {
  const db = getDb();
  // A visit may have been created before anyone opened the directory.
  if (db.select({ id: customers.id }).from(customers).where(isNull(customers.customerGroupId)).get()) {
    db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });
  }
  const normalized = normalizeCustomerGroupName(keyword);
  const id = /^[1-9]\d*$/.test(keyword) ? Number(keyword) : NaN;
  // Use literal substring matching: '%' and '_' are ordinary customer name characters.
  const match = or(
    sql`instr(${customerGroups.normalizedName}, ${normalized}) > 0`,
    Number.isSafeInteger(id) ? eq(customerGroups.id, id) : undefined,
  );
  const industry = sql<string | null>`coalesce(${customerMasterProfiles.industry}, (
    select trim(${customers.industry}) from ${customers}
    where ${customers.customerGroupId} = ${customerGroups.id}
      and ${customers.source} <> 'deleted'
      and trim(${customers.industry}) not in ('', '未知行业')
    order by ${customers.visitAt} desc, ${customers.createdAt} desc, ${customers.id} desc limit 1
  ))`;
  return db.select({
    id: customerGroups.id, name: customerGroups.name, industry,
  }).from(customerGroups)
    .leftJoin(customerMasterProfiles, eq(customerGroups.id, customerMasterProfiles.customerGroupId))
    .where(and(match, availableObject("customer", customerGroups.id), gt(customerGroups.id, cursor ?? 0)))
    .orderBy(asc(customerGroups.id)).limit(limit + 1).all();
}

export function projectByExactCode(code: string, userId: number) {
  const project = getDb().select({
    id: projects.id, name: projects.name, code: projects.code,
    accessLevel: projects.accessLevel, ownerUserId: projects.ownerUserId,
    membership: { role: projectMembers.role, canViewConfidential: projectMembers.canViewConfidential },
  }).from(projects)
    .leftJoin(projectMembers, and(eq(projectMembers.projectId, projects.id),
      eq(projectMembers.userId, userId), isNull(projectMembers.leftAt)))
    .where(and(eq(projects.code, code), availableObject("project", projects.id), inArray(projects.status, ["active", "on_hold", "completed"])))
    .get();
  if (!project) return undefined;
  return { ...project, approvedReaderId: hasProjectGrant(userId, project.id) ? userId : undefined };
}
