import { approvedCustomers, deletedCustomers } from "../../../db/repositories/access/grants";
import { TRPCError } from "@trpc/server";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { canMaintainMaster, canReadMaster, canTransferCustomerOwner, historicIndustry, type CustomerReader } from "../../../domain/customer/masterAccess";
import { customerPickerRows, visitListRows, visitsByName, visitBySlug, visitById, directoryData, masterHeader, readMasterHeader, masterVisits, masterOwners } from "../../../db/repositories/customer/masterRead";
import { canWriteCustomerGroupIn, CUSTOMER_GROUP_WRITABLE_ROLES } from "../../services/customerPolicy";
import { getDb, type AppDatabase } from "../../queries/connection";
import { createContactPrivacyProjection } from "./contactPrivacyProjection";

function denyMaster(): never {
  throw new TRPCError({ code: "FORBIDDEN", message: "暂无该客户主档的查看权限" });
}

export function requireMasterRead(actor: CustomerReader, groupId: number) {
  const header = masterHeader({ groupId });
  if (!header) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  return authorize(actor, header);
}

type MasterReader = Pick<AppDatabase, "select" | "get" | "all">;

export function requireMasterReadIn(actor: CustomerReader, groupId: number, reader: MasterReader) {
  const header = readMasterHeader({ groupId }, reader);
  if (!header) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  return authorize(actor, header, reader);
}

type MasterHeader = NonNullable<ReturnType<typeof masterHeader>>;

function masterAccess(actor: CustomerReader, header: MasterHeader, db: MasterReader = getDb()) {
  const { group, profile } = header;
  const follower = profile?.initialFollowerUserId;
  const canWrite = canMaintainMaster(actor, follower, follower == null && canWriteCustomerGroupIn(actor, group.id, db));
  return { canWrite, canRead: canReadMaster(group.id, canWrite, canWrite ? undefined : approvedCustomers(actor.id, group.id, db)) };
}

function authorize(actor: CustomerReader, header: MasterHeader, db: MasterReader = getDb()) {
  const { canWrite, canRead } = masterAccess(actor, header, db);
  if (!canRead) denyMaster();
  return canWrite;
}

export function canReadCustomerMaster(actor: CustomerReader, groupId: number) {
  const header = masterHeader({ groupId });
  return header !== null && masterAccess(actor, header).canRead;
}

export function readCustomerMaster(actor: CustomerReader, key: { groupId: number } | { name: string }) {
  const header = masterHeader(key);
  if (!header) return null;
  const { group, profile } = header;
  const canWrite = authorize(actor, header);
  const visits = masterVisits(group.id);
  const privacy = createContactPrivacyProjection();
  // Optional for cached older DTOs; current reads stamp and project the same state.
  const stamp: { contactPrivacy?: ReturnType<typeof privacy.stateForGroup> } = { contactPrivacy: privacy.stateForGroup(group.id) };
  return {
    ...group,
    industry: profile?.industry ?? historicIndustry(visits.find(visit => historicIndustry(visit.industry))?.industry),
    focusStageId: profile?.focusStageId ?? null,
    focusStageName: profile?.focusStageName ?? null,
    ownerUserId: profile?.initialFollowerUserId ?? null,
    canTransferOwner: canTransferCustomerOwner(actor, profile?.initialFollowerUserId ?? null),
    initialFollowerName: profile?.initialFollowerName ?? profile?.initialFollowerUsername ?? null,
    lastVisitAt: visits[0]?.visitAt ?? null,
    canWrite,
    ...stamp,
    visits: privacy.forGroup(group.id, visits),
  };
}

// Batch lookup mirrors latestVisitForGroup without one database round trip per card.
export function directoryAccess(actor: CustomerReader) {
  const deleted = deletedCustomers();
  if (actor.role === "admin") return (id: number) => !deleted.has(id);
  const { assignments, profiles, recent } = masterOwners(actor.id, CUSTOMER_GROUP_WRITABLE_ROLES);
  const approved = approvedCustomers(actor.id);
  const assigned = new Set(assignments.map(row => row.groupId));
  const followers = new Map(profiles.map(row => [row.groupId, row.follower]));
  const latest = new Map<number, number | null>();
  for (const visit of recent) {
    if (visit.groupId !== null && !latest.has(visit.groupId)) latest.set(visit.groupId, visit.userId);
  }
  return (id: number) => !deleted.has(id) && canReadMaster(id, canMaintainMaster(actor, followers.get(id),
    assigned.has(id) || latest.get(id) === actor.id), approved);
}

export function listCustomerDirectory(actor: CustomerReader) {
  const { groups, visits } = directoryData();
  const readable = directoryAccess(actor);
  const projection = createContactPrivacyProjection();
  const byGroup = new Map<number, typeof visits>();
  for (const visit of visits) {
    if (visit.groupId === null) continue;
    const list = byGroup.get(visit.groupId) ?? [];
    list.push(visit);
    byGroup.set(visit.groupId, list);
  }
  return groups.map((group): {
    id: number;
    name: string;
    industry: string | null;
    visits?: typeof visits;
    latestSummary?: string | null;
    lastVisitAt?: Date | null;
  } => {
    const visits = byGroup.get(group.id) ?? [];
    const industry = group.industry ?? historicIndustry(visits.find(visit => historicIndustry(visit.industry))?.industry);
    if (!readable(group.id)) return { id: group.id, name: group.name, industry };
    return projection.forGroup(group.id, {
      ...group, industry,
      latestSummary: visits.find(visit => visit.source !== PENDING_VISIT_MATERIALS)?.summary ?? null,
      lastVisitAt: visits[0]?.visitAt ?? null,
      visits,
    });
  });
}

type VisitIdentity = { customerGroupId: number | null; userId: number | null };

function visitFilter(actor: CustomerReader) {
  const readable = directoryAccess(actor);
  return (visit: VisitIdentity) => visit.customerGroupId === null
    ? actor.role === "admin" || visit.userId === actor.id
    : readable(visit.customerGroupId);
}

export function listReadableVisits(actor: CustomerReader) {
  const projection = createContactPrivacyProjection();
  return visitListRows().filter(visitFilter(actor))
    .map(({ customerGroupId: _groupId, ...visit }) => projection.forVisit(visit.id, visit));
}

export function readVisitsByName(actor: CustomerReader, name: string) {
  const rows = visitsByName(name);
  const allowed = rows.filter(visitFilter(actor));
  if (rows.length && !allowed.length) denyMaster();
  const projection = createContactPrivacyProjection();
  return allowed.map(visit => projection.forVisit(visit.id, visit));
}

function checkVisit(actor: CustomerReader, visit: VisitIdentity) {
  if (visit.customerGroupId !== null) requireMasterRead(actor, visit.customerGroupId);
  else if (actor.role !== "admin" && visit.userId !== actor.id) denyMaster();
}

export function readVisitBySlug(actor: CustomerReader, slug: string) {
  const visit = visitBySlug(slug);
  if (visit) checkVisit(actor, visit);
  return visit ? createContactPrivacyProjection().forVisit(visit.id, visit) : null;
}

export function requireVisitRead(actor: CustomerReader, id: number) {
  const visit = visitById(id);
  if (!visit) throw new TRPCError({ code: "NOT_FOUND", message: "拜访不存在" });
  checkVisit(actor, visit);
}

export function customerPicker(actor: CustomerReader) {
  const groups = customerPickerRows();
  const readable = directoryAccess(actor);
  return groups.map((group): { id: number; name: string; visitCount?: number; lastVisitAt?: number | null } =>
    readable(group.id) ? group : { id: group.id, name: group.name });
}
