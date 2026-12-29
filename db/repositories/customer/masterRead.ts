import { availableObject } from "../access/grants";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { sql, asc, desc, eq, isNull, and, inArray } from "drizzle-orm";
import { normalizeCustomerGroupName } from "../../customerGroupIdentity";
import { customerGroups, customerMasterProfiles, customers, stages, users, groupRoleAssignments } from "../../schema";
import { getDb, type AppDatabase } from "../../../api/queries/connection";

type Writer = Pick<AppDatabase, "select" | "insert" | "update">;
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

export function directoryData() {
  const db = getDb();
  db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });
  const groups = db.select({
    id: customerGroups.id,
    name: customerGroups.name,
    industry: customerMasterProfiles.industry,
  }).from(customerGroups)
    .leftJoin(customerMasterProfiles, eq(customerMasterProfiles.customerGroupId, customerGroups.id))
    .where(availableObject("customer", customerGroups.id))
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
  return { groups, visits };
}

export function masterHeader(key: { groupId: number } | { name: string }) {
  const db = getDb();
  const hasUnlinkedVisits = db.select({ id: customers.id }).from(customers)
    .where(isNull(customers.customerGroupId)).get();
  if (hasUnlinkedVisits) db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });
  return readMasterHeader(key, db);
}

export function readMasterHeader(
  key: { groupId: number } | { name: string },
  db: Pick<AppDatabase, "select" | "get"> = getDb(),
) {
  // 名称入口历史上定位拜访。即使旧名被另一个主档采用，仍先沿原拜访关联读取。
  const legacyVisit = "name" in key ? db.select({ groupId: customers.customerGroupId })
    .from(customers).where(eq(customers.name, key.name)).orderBy(...byVisitDate).get() : null;
  const groupId = "groupId" in key ? key.groupId : legacyVisit?.groupId ?? null;
  const group = db.select({ id: customerGroups.id, name: customerGroups.name })
    .from(customerGroups).where(and(availableObject("customer", customerGroups.id, db), groupId !== null
      ? eq(customerGroups.id, groupId)
      : eq(customerGroups.normalizedName, normalizeCustomerGroupName("name" in key ? key.name : "")))).get();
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
  return { group, profile };
}

export function masterVisits(groupId: number) {
  return getDb().select().from(customers).where(eq(customers.customerGroupId, groupId))
    .orderBy(...byVisitDate).all();
}

// 已整理拜访优先；批量目录和单客户判权必须选中同一位历史跟进人。
export function ownerVisitOrder() {
  return [sql`${customers.source} = ${PENDING_VISIT_MATERIALS}`, desc(customers.visitAt), desc(customers.id)] as const;
}

export function masterOwners(userId: number, roles: string[]) {
  const db = getDb();
  const assignments = db.select({ groupId: groupRoleAssignments.customerGroupId })
    .from(groupRoleAssignments).where(and(eq(groupRoleAssignments.userId, userId),
      inArray(groupRoleAssignments.role, roles))).all();
  const profiles = db.select({ groupId: customerMasterProfiles.customerGroupId,
    follower: customerMasterProfiles.initialFollowerUserId }).from(customerMasterProfiles).all();
  const recent = db.select({ groupId: customers.customerGroupId, userId: customers.userId })
    .from(customers).orderBy(...ownerVisitOrder()).all();
  return { assignments, profiles, recent };
}

export function visitListRows() {
  return getDb()
      .select({
        customerGroupId: customers.customerGroupId,
        id: customers.id,
        slug: customers.slug,
        name: customers.name,
        industry: customers.industry,
        summary: customers.summary,
        data: customers.data,
        source: customers.source,
        userId: customers.userId,
        createdByName: customers.createdByName,
        meetingContext: customers.meetingContext,
        visitNumber: customers.visitNumber,
        visitPurpose: customers.visitPurpose,
        createdAt: customers.createdAt,
        updatedAt: customers.updatedAt,
      })
      .from(customers)
      .orderBy(customers.name).all();
}

export function visitsByName(name: string) {
  return getDb().select().from(customers).where(eq(customers.name, name)).orderBy(customers.createdAt).all();
}

export function visitBySlug(slug: string) {
  return getDb().select().from(customers).where(eq(customers.slug, slug)).get();
}

export function visitById(id: number) {
  return getDb().select({ customerGroupId: customers.customerGroupId, userId: customers.userId })
    .from(customers).where(eq(customers.id, id)).get();
}

export function customerPickerRows() {
    const db = getDb();
    db.transaction(linkLegacyCustomerVisits, { behavior: "immediate" });
    // 口径：v2.1 中一行 customers 就是一次真实拜访（每行有独立 visit_at / 原稿 /
    // 拜访总结；同次拜访补材料属于同一行的增量，见 #78），没有独立的 visits 表。
    // 用显式 LEFT JOIN + GROUP BY 计数：不用相关子查询，避免 SQLite 把未限定表名的
    // "id" 解析成内层 customers.id，导致每组都数到全表客户（#82）。
    return db
      .select({
        id: customerGroups.id,
        name: customerGroups.name,
        visitCount: sql<number>`count(${customers.id})`,
        lastVisitAt: sql<number | null>`max(${customers.visitAt})`,
      })
      .from(customerGroups)
      .leftJoin(customers, eq(customers.customerGroupId, customerGroups.id))
      .where(availableObject("customer", customerGroups.id))
      .groupBy(customerGroups.id)
      .orderBy(desc(customerGroups.updatedAt)).all();
}
