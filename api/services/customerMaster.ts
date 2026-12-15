import { TRPCError } from "@trpc/server";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { asc, desc, eq, isNull } from "drizzle-orm";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";
import { customerGroups, customerMasterProfiles, customers, stages, users } from "@db/schema";
import { getDb, type AppDatabase } from "../queries/connection";
import { canWriteCustomerGroupIn, type CustomerActor } from "./customerPolicy";

type Reader = Pick<AppDatabase, "select">;
type Writer = Pick<AppDatabase, "select" | "insert" | "update">;
type MasterFields = { name: string; industry?: string; focusStageId?: number | null };

const duplicateMessage = "已存在同名客户，请使用已有客户";
const byVisitDate = [desc(customers.visitAt), desc(customers.createdAt), desc(customers.id)] as const;

export function linkLegacyCustomerVisits(db: Writer) {
  const unlinked = db.select({ id: customers.id, name: customers.name })
    .from(customers).where(isNull(customers.customerGroupId)).all();
  for (const visit of unlinked) {
    const normalizedName = normalizeCustomerGroupName(visit.name);
    db.insert(customerGroups).values({ name: visit.name.trim(), normalizedName })
      .onConflictDoNothing({ target: customerGroups.normalizedName }).run();
    const group = db.select({ id: customerGroups.id }).from(customerGroups)
      .where(eq(customerGroups.normalizedName, normalizedName)).get()!;
    db.update(customers).set({ customerGroupId: group.id, updatedAt: new Date() })
      .where(eq(customers.id, visit.id)).run();
  }
}

function historicIndustry(value: string | null | undefined) {
  const industry = value?.trim();
  return industry && industry !== "未知行业" ? industry : null;
}

export function listCustomerDirectory() {
  const db = getDb();
  db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });
  const groups = db.select({
    id: customerGroups.id,
    name: customerGroups.name,
    industry: customerMasterProfiles.industry,
  }).from(customerGroups)
    .leftJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
    .orderBy(asc(customerGroups.name)).all();
  const visits = db.select({
    id: customers.id,
    groupId: customers.customerGroupId,
    industry: customers.industry,
    summary: customers.summary,
    source: customers.source,
    visitAt: customers.visitAt,
    visitNumber: customers.visitNumber,
    meetingContext: customers.meetingContext,
    visitPurpose: customers.visitPurpose,
  }).from(customers).orderBy(...byVisitDate).all();
  const byGroup = new Map<number, typeof visits>();
  for (const visit of visits) {
    if (visit.groupId === null) continue;
    const list = byGroup.get(visit.groupId) ?? [];
    list.push(visit);
    byGroup.set(visit.groupId, list);
  }
  return groups.map(group => {
    const visits = byGroup.get(group.id) ?? [];
    return {
      ...group,
      industry: group.industry ?? historicIndustry(visits.find(visit => historicIndustry(visit.industry))?.industry),
      latestSummary: visits.find(visit => visit.source !== PENDING_VISIT_MATERIALS)?.summary ?? null,
      lastVisitAt: visits[0]?.visitAt ?? null,
      visits,
    };
  });
}

function canWriteMaster(actor: CustomerActor, groupId: number, followerId: number | null | undefined, db: Reader) {
  if (actor.role === "admin") return true;
  // 独立建档的跟进人只获得主档编辑资格，历史客户仍沿用客户组权限。
  return followerId == null
    ? canWriteCustomerGroupIn(actor, groupId, db)
    : followerId === actor.id;
}

export function readCustomerMaster(actor: CustomerActor, key: { groupId: number } | { name: string }) {
  const db = getDb();
  const hasUnlinkedVisits = db.select({ id: customers.id }).from(customers)
    .where(isNull(customers.customerGroupId)).get();
  if (hasUnlinkedVisits) db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });

  // 名称入口历史上定位拜访。即使旧名被另一个主档采用，仍先沿原拜访关联读取。
  const legacyVisit = "name" in key ? db.select({ groupId: customers.customerGroupId })
    .from(customers).where(eq(customers.name, key.name)).orderBy(...byVisitDate).get() : null;
  const groupId = "groupId" in key ? key.groupId : legacyVisit?.groupId ?? null;
  const group = db.select({ id: customerGroups.id, name: customerGroups.name })
    .from(customerGroups).where(groupId !== null
      ? eq(customerGroups.id, groupId)
      : eq(customerGroups.normalizedName, normalizeCustomerGroupName("name" in key ? key.name : ""))).get();
  if (!group) return null;
  const profile = db.select({
    industry: customerMasterProfiles.industry,
    focusStageId: customerMasterProfiles.focusStageId,
    focusStageName: stages.name,
    initialFollowerUserId: customerMasterProfiles.initialFollowerUserId,
    initialFollowerName: users.displayName,
    initialFollowerUsername: users.username,
  }).from(customerMasterProfiles)
    .leftJoin(stages, eq(stages.id, customerMasterProfiles.focusStageId))
    .leftJoin(users, eq(users.id, customerMasterProfiles.initialFollowerUserId))
    .where(eq(customerMasterProfiles.customerGroupId, group.id)).get();
  const visits = db.select().from(customers).where(eq(customers.customerGroupId, group.id))
    .orderBy(...byVisitDate).all();
  return {
    ...group,
    industry: profile?.industry ?? historicIndustry(visits.find(visit => historicIndustry(visit.industry))?.industry),
    focusStageId: profile?.focusStageId ?? null,
    focusStageName: profile?.focusStageName ?? null,
    initialFollowerName: profile?.initialFollowerName ?? profile?.initialFollowerUsername ?? null,
    lastVisitAt: visits[0]?.visitAt ?? null,
    canWrite: canWriteMaster(actor, group.id, profile?.initialFollowerUserId, db),
    visits,
  };
}

function validateFocusStage(db: Reader, stageId: number | null | undefined) {
  if (stageId == null) return;
  const stage = db.select({ id: stages.id }).from(stages).where(eq(stages.id, stageId)).get();
  if (!stage) throw new TRPCError({ code: "BAD_REQUEST", message: "请选择有效的重点方向阶段" });
}

export function createCustomerMaster(actor: CustomerActor, fields: MasterFields) {
  const db = getDb();
  const normalizedName = normalizeCustomerGroupName(fields.name);
  return db.transaction(tx => {
    linkLegacyCustomerVisits(tx);
    const existing = tx.select({ id: customerGroups.id, name: customerGroups.name })
      .from(customerGroups).where(eq(customerGroups.normalizedName, normalizedName)).get();
    if (existing) return { ...existing, existed: true };

    validateFocusStage(tx, fields.focusStageId);
    const group = tx.insert(customerGroups).values({ name: fields.name, normalizedName })
      .returning({ id: customerGroups.id, name: customerGroups.name }).get();
    tx.insert(customerMasterProfiles).values({
      customerGroupId: group.id,
      industry: fields.industry || null,
      focusStageId: fields.focusStageId ?? null,
      initialFollowerUserId: actor.id,
    }).run();
    return { ...group, existed: false };
  }, { behavior: "immediate" });
}

export function updateCustomerMaster(actor: CustomerActor, groupId: number, fields: MasterFields) {
  const db = getDb();
  return db.transaction(tx => {
    const group = tx.select().from(customerGroups).where(eq(customerGroups.id, groupId)).get();
    if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
    const profile = tx.select().from(customerMasterProfiles)
      .where(eq(customerMasterProfiles.customerGroupId, groupId)).get();
    if (!canWriteMaster(actor, groupId, profile?.initialFollowerUserId, tx)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "你只有此客户的查看权限" });
    }
    linkLegacyCustomerVisits(tx);
    const normalizedName = normalizeCustomerGroupName(fields.name);
    const duplicate = tx.select({ id: customerGroups.id }).from(customerGroups)
      .where(eq(customerGroups.normalizedName, normalizedName)).get();
    if (duplicate && duplicate.id !== groupId) {
      throw new TRPCError({ code: "CONFLICT", message: duplicateMessage });
    }
    if (fields.industry === "") {
      const industries = tx.select({ industry: customers.industry }).from(customers)
        .where(eq(customers.customerGroupId, groupId)).all();
      if (profile?.industry || industries.some(visit => historicIndustry(visit.industry))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "客户已有行业，请填写正确的行业后再保存" });
      }
    }
    validateFocusStage(tx, fields.focusStageId);
    tx.update(customerGroups).set({ name: fields.name, normalizedName, updatedAt: new Date() })
      .where(eq(customerGroups.id, groupId)).run();
    if (fields.industry === undefined && fields.focusStageId === undefined) {
      return { id: groupId, name: fields.name };
    }
    const values = { industry: fields.industry === undefined ? profile?.industry ?? null : fields.industry || null,
      focusStageId: fields.focusStageId === undefined ? profile?.focusStageId ?? null : fields.focusStageId };
    tx.insert(customerMasterProfiles).values({ customerGroupId: groupId, ...values })
      .onConflictDoUpdate({ target: customerMasterProfiles.customerGroupId, set: values }).run();
    return { id: groupId, name: fields.name };
  }, { behavior: "immediate" });
}

export { canWriteMaster };
