import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current))
    sqlite.exec(statement);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT customer_group_test"));
afterEach(() =>
  sqlite.exec(
    "ROLLBACK TO customer_group_test; RELEASE customer_group_test"
  )
);
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "fixture_hash",
      displayName: username,
      role,
      status: "approved",
      tokenVersion: 0,
    })
    .returning()
    .get();
}

function callerFor(user: {
  id: number;
  role: string;
  username: string;
  displayName: string | null;
}) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

function createGroup(name: string) {
  return db
    .insert(schema.customerGroups)
    .values({
      name,
      normalizedName: normalizeCustomerGroupName(name),
    })
    .returning()
    .get();
}

let visitSequence = 0;

function createVisit(opts: {
  id?: number;
  groupId?: number | null;
  name?: string;
  visitNumber?: number | null;
  visitAt?: Date | null;
  data?: Record<string, unknown>;
}) {
  visitSequence += 1;
  const name = opts.name ?? `拜访客户 ${visitSequence}`;
  return db
    .insert(schema.customers)
    .values({
      id: opts.id,
      slug: `fixture-visit-${visitSequence}`,
      name,
      industry: "测试行业",
      summary: "测试摘要",
      data: opts.data ?? { material: "会议纪要" },
      source: "upload",
      customerGroupId: opts.groupId ?? null,
      visitNumber: opts.visitNumber ?? 1,
      visitAt: opts.visitAt ?? new Date("2026-11-01T00:00:00Z"),
    })
    .returning()
    .get();
}

describe("customerGroup.transferOwner", () => {
  it("transfers master rights immediately, retaining profile, visits and the project owner", async () => {
    const from = createUser("user", "current");
    const to = createUser("user", "next");
    const old = callerFor(from).customerGroup;
    const next = callerFor(to).customerGroup;
    const group = await old.createMaster({ name: "移交客户", industry: "制造" });
    const key = { groupId: group.id };
    const visit = createVisit({ ...key, name: group.name });
    db.update(schema.customers).set({ userId: from.id }).where(eq(schema.customers.id, visit.id)).run();
    const project = db.insert(schema.projects).values({
      customerGroupId: group.id, ownerUserId: from.id, code: "TRANSFER-1", name: "关联项目",
    }).returning().get();
    const input = { ...key, expectedOwnerUserId: from.id, ownerUserId: to.id };
    await expect(next.transferOwner(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await old.transferOwner(input)).toEqual({ ...key, ownerUserId: to.id, canStillManage: false });
    await expect(old.getMaster(key)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(old.rename({ id: group.id, name: "失效改名" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(old.transferOwner(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await old.directory()).toEqual([{ id: group.id, name: group.name, industry: "制造" }]);
    expect(await next.getMaster(key)).toMatchObject({
      ownerUserId: to.id, initialFollowerName: to.username, canTransferOwner: true,
      canWrite: true, industry: "制造", visits: [{ id: visit.id, userId: from.id }],
    });
    await next.updateMaster({ ...key, name: "新负责人已修改" });
    expect(db.select().from(schema.projects).all()).toEqual([project]);
    expect(db.select().from(schema.auditLogs).all()).toMatchObject([{
      actorUserId: from.id, entityId: group.id, action: "customer.owner.transfer",
      beforeJson: { ownerUserId: from.id }, afterJson: { ownerUserId: to.id },
    }]);
  });

  it("keeps legacy editing separate from the first assignment, with or without an existing profile", async () => {
    const admin = createUser("admin", "manager");
    const visitor = createUser("user", "visitor");
    const sales = createUser("user", "sales");
    const to = createUser("user", "recipient");
    for (const name of ["无主档资料", "有主档资料"]) {
      const group = createGroup(name);
      const key = { groupId: group.id };
      const visit = createVisit({ ...key, name });
      db.update(schema.customers).set({ userId: visitor.id }).where(eq(schema.customers.id, visit.id)).run();
      db.insert(schema.groupRoleAssignments).values({
        customerGroupId: group.id, role: "sales", userId: sales.id, updatedBy: admin.id,
      }).run();
      if (name === "有主档资料") {
        db.insert(schema.customerMasterProfiles).values({ customerGroupId: group.id, industry: "物流" }).run();
      }
      const input = { ...key, expectedOwnerUserId: null, ownerUserId: to.id };
      for (const actor of [sales, visitor]) {
        const api = callerFor(actor).customerGroup;
        expect(await api.getMaster(key)).toMatchObject({ ownerUserId: null, canWrite: true, canTransferOwner: false });
        await expect(api.transferOwner(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(await callerFor(admin).customerGroup.transferOwner(input)).toMatchObject({ canStillManage: true });
      expect(await callerFor(to).customerGroup.getMaster(key)).toMatchObject({
        ownerUserId: to.id, industry: name === "有主档资料" ? "物流" : "测试行业",
      });
      await expect(callerFor(sales).customerGroup.getMaster(key)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("allows just one stale-snapshot competitor, including the first assignment", async () => {
    const first = callerFor(createUser("admin", "admin-one")).customerGroup;
    const second = callerFor(createUser("admin", "admin-two")).customerGroup;
    const groupId = createGroup("并发交接").id;
    const a = createUser("user", "a").id;
    const b = createUser("user", "b").id;
    const c = createUser("user", "c").id;
    let expectedOwnerUserId: number | null = null;
    for (const ids of [[a, b], [a, b, c]]) {
      const before = db.select().from(schema.auditLogs).all().length;
      const key = { groupId, expectedOwnerUserId };
      const candidates = ids.filter(id => id !== expectedOwnerUserId);
      const result = await Promise.allSettled([
        first.transferOwner({ ...key, ownerUserId: candidates[0] }),
        second.transferOwner({ ...key, ownerUserId: candidates[1] }),
      ]);
      expect(result.filter(item => item.status === "rejected")).toMatchObject([{ reason: { code: "CONFLICT" } }]);
      const winner = result.find(item => item.status === "fulfilled");
      expect(winner?.status).toBe("fulfilled");
      const current = await first.getMaster({ groupId });
      expect(current?.ownerUserId).toBe(winner?.status === "fulfilled" ? winner.value.ownerUserId : null);
      expect(db.select().from(schema.auditLogs).all()).toHaveLength(before + 1);
      expectedOwnerUserId = current!.ownerUserId;
    }
  });

  it("refuses invalid recipients, stale admin sessions and forged or missing inputs", async () => {
    const admin = createUser("admin", "manager");
    const api = callerFor(admin).customerGroup;
    const owner = createUser("user", "owner");
    const to = createUser("user", "recipient");
    const group = await callerFor(owner).customerGroup.createMaster({ name: "校验客户" });
    const input = { groupId: group.id, expectedOwnerUserId: owner.id, ownerUserId: to.id };
    const invalid: Record<string, unknown>[] = [
      { actorId: 999 }, { expectedOwnerUserId: undefined }, { ownerUserId: owner.id }, { ownerUserId: 0 }, { ownerUserId: 9999 },
    ];
    for (const extra of invalid) {
      await expect(api.transferOwner({ ...input, ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(api.transferOwner({ ...input, groupId: 9999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const status of ["pending", "disabled", "rejected"]) {
      db.update(schema.users).set({ status }).where(eq(schema.users.id, to.id)).run();
      await expect(api.transferOwner(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    db.update(schema.users).set({ status: "approved" }).where(eq(schema.users.id, to.id)).run();
    db.update(schema.users).set({ role: "user" }).where(eq(schema.users.id, admin.id)).run();
    await expect(api.transferOwner(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, owner.id)).run();
    await expect(callerFor(owner).customerGroup.transferOwner(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
    const replacement = callerFor(createUser("admin", "replacement")).customerGroup;
    await replacement.transferOwner(input);
    expect(await replacement.getMaster({ groupId: group.id })).toMatchObject({ ownerUserId: to.id });
  });

  it("rolls back the binding if audit persistence fails and allows a clean retry", async () => {
    const owner = createUser("user", "owner");
    const api = callerFor(owner).customerGroup;
    const group = await api.createMaster({ name: "回滚客户" });
    const input = { groupId: group.id, expectedOwnerUserId: owner.id, ownerUserId: createUser("user", "to").id };
    sqlite.exec("CREATE TEMP TRIGGER reject_owner_log BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END");
    await expect(api.transferOwner(input)).rejects.toThrow("audit unavailable");
    expect(await api.getMaster({ groupId: group.id })).toMatchObject({ ownerUserId: owner.id });
    sqlite.exec("DROP TRIGGER reject_owner_log");
    await api.transferOwner(input);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
  });
});

describe("customer master directory", () => {
  it("creates a standalone master once and keeps it visible to a different session", async () => {
    const owner = createUser("user", "master-creator");
    const viewer = createUser("user", "master-viewer");
    const caller = callerFor(owner);
    await expect(caller.customerGroup.createMaster({ name: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const results = await Promise.all([
      caller.customerGroup.createMaster({ name: "  客户甲  " }),
      callerFor(viewer).customerGroup.createMaster({ name: "客户甲" }),
    ]);
    expect(results.filter(result => !result.existed)).toHaveLength(1);
    expect(results[0].id).toBe(results[1].id);
    const groupId = results[0].id;
    const outsider = callerFor(results[0].existed ? owner : viewer);
    expect(await outsider.customerGroup.directory()).toEqual([{ id: groupId, name: "客户甲", industry: null }]);
    await expect(outsider.customerGroup.getMaster({ groupId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await callerFor(results[0].existed ? viewer : owner).customerGroup.getMaster({ groupId })).toMatchObject({
      id: groupId, initialFollowerName: results[0].existed ? viewer.username : owner.username, visits: [],
    });
    expect(db.select().from(schema.customers).all()).toEqual([]);
  });

  it("reuses a same-name legacy group even when the directory has not been opened", async () => {
    const caller = callerFor(createUser("admin", "legacy-master-creator"));
    const visit = createVisit({ name: "  历史客户  " });
    const result = await caller.customerGroup.createMaster({ name: "历史客户" });
    expect(result).toMatchObject({ existed: true, name: "历史客户" });
    expect(await caller.customerGroup.getMaster({ groupId: result.id })).toMatchObject({
      industry: "测试行业", initialFollowerName: null, visits: [expect.objectContaining({ id: visit.id })],
    });
    expect(db.select().from(schema.customerMasterProfiles).all()).toEqual([]);
  });

  it("resolves the first direct link to a group with an unlinked normalized-name visit", async () => {
    const caller = callerFor(createUser("admin", "legacy-master-reader"));
    const group = createGroup("直接访问");
    const visit = createVisit({ name: "  直接访问  " });
    expect(await caller.customerGroup.getMaster({ name: group.name })).toMatchObject({
      id: group.id, visits: [expect.objectContaining({ id: visit.id })],
    });
  });

  it("keeps the original visit, project stage and read-only scope when profiles change", async () => {
    const owner = createUser("user", "profile-owner");
    const uploader = createUser("user", "visit-uploader");
    const caller = callerFor(owner);
    const readonly = callerFor(uploader);
    const group = await caller.customerGroup.createMaster({ name: "原客户名" });
    const visit = createVisit({ name: group.name, groupId: group.id });
    db.update(schema.customers).set({ userId: uploader.id }).where(eq(schema.customers.id, visit.id)).run();
    const projectStage = db.insert(schema.stages).values({ name: "原项目阶段", stageType: "project", order: 1 }).returning().get();
    const focusStage = db.insert(schema.stages).values({ name: "新重点方向", stageType: "opportunity", order: 2 }).returning().get();
    const project = db.insert(schema.projects).values({
      code: "MASTER-PROFILE", name: "关联项目", customerGroupId: group.id, ownerUserId: owner.id, stageId: projectStage.id,
    }).returning().get();
    await expect(readonly.customerGroup.getMaster({ groupId: group.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(readonly.customerGroup.updateMaster({ groupId: group.id, name: "越权改名" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(readonly.customerGroup.rename({ id: group.id, name: "旧接口越权改名" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await caller.customerGroup.getMaster({ groupId: group.id })).toMatchObject({ canWrite: true });
    expect(await caller.customerGroup.getBusinessState({ groupId: group.id })).toMatchObject({ canWrite: false });

    await expect(caller.customerGroup.updateMaster({ groupId: group.id, name: "误改名", industry: "  " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.customerGroup.updateMaster({ groupId: group.id, name: "误改名", focusStageId: 999999 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await caller.customerGroup.getMaster({ groupId: group.id })).toMatchObject({ name: group.name });
    await caller.customerGroup.updateMaster({ groupId: group.id, name: " 修改后 ", industry: " 新行业 ", focusStageId: focusStage.id });

    expect(await caller.customerGroup.getMaster({ groupId: group.id })).toMatchObject({
      name: "修改后", industry: "新行业", focusStageId: focusStage.id, focusStageName: focusStage.name,
      visits: [expect.objectContaining({ id: visit.id, name: "原客户名", customerGroupId: group.id })],
    });
    expect(db.select().from(schema.projects).where(eq(schema.projects.id, project.id)).get()).toEqual(project);
    await expect(caller.stage.delete({ id: focusStage.id })).rejects.toThrow("有关联客户");
    await caller.customerGroup.createMaster({ name: "原客户名" });
    expect(await caller.customerGroup.getMaster({ name: "原客户名" })).toMatchObject({ id: group.id });
    const other = await caller.customerGroup.createMaster({ name: "另一个客户" });
    await expect(caller.customerGroup.updateMaster({ groupId: other.id, name: " 修改后 " })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("customerGroup.list visitCount", () => {
  it("counts real visit rows per group, including 0/1/multiple visits and no cross-group leakage", async () => {
    const user = createUser("admin", "visit-count-admin");
    const caller = callerFor(user);

    const emptyGroup = createGroup("空拜访分组");
    const singleGroup = createGroup("首次拜访客户");
    const multiGroup = createGroup("三次拜访客户");
    const materialGroup = createGroup("同次多材料客户");

    // 复现 #82 的数据形态：分组 id 与唯一一条拜访的客户 id 恰好对齐。
    // 旧的相关子查询会把 "id" 解析成内层 customers.id，导致每个分组都数到
    // 全表已对齐的客户行（生产表现就是所有客户都显示 4 次拜访）。
    createVisit({ id: singleGroup.id, groupId: singleGroup.id, name: singleGroup.name });
    createVisit({ id: multiGroup.id, groupId: multiGroup.id, name: multiGroup.name, visitNumber: 1 });
    createVisit({ id: materialGroup.id, groupId: materialGroup.id, name: materialGroup.name });

    // 同一分组的三次真实拜访：1 条对齐 + 2 条普通记录。
    createVisit({ groupId: multiGroup.id, name: multiGroup.name, visitNumber: 2, visitAt: new Date("2026-11-02T00:00:00Z") });
    createVisit({ groupId: multiGroup.id, name: multiGroup.name, visitNumber: 3, visitAt: new Date("2026-11-03T00:00:00Z") });

    const groups = await caller.customerGroup.list();
    expect(groups).toHaveLength(4);

    const byName = new Map(groups.map(group => [group.name, group]));
    expect(byName.get(emptyGroup.name)?.visitCount).toBe(0);
    expect(byName.get(emptyGroup.name)?.lastVisitAt).toBeNull();
    expect(byName.get(singleGroup.name)?.visitCount).toBe(1);
    expect(byName.get(multiGroup.name)?.visitCount).toBe(3);
    expect(byName.get(materialGroup.name)?.visitCount).toBe(1);

    const multiLastVisit = byName.get(multiGroup.name)?.lastVisitAt;
    expect(multiLastVisit).not.toBeNull();
    expect(new Date(Number(multiLastVisit) * 1000).toISOString()).toBe(
      "2026-11-03T00:00:00.000Z"
    );
  });

  it("does not multiply a single visit by materials stored in the same visit row", async () => {
    const user = createUser("admin", "multi-material-admin");
    const caller = callerFor(user);
    const group = createGroup("同次四份材料客户");

    createVisit({
      groupId: group.id,
      name: group.name,
      data: {
        meeting_transcript: "首次拜访录音转写",
        customer_summary: "需求概要",
        materials: [
          { type: "meeting_notes", title: "会议纪要" },
          { type: "requirement_doc", title: "需求文档" },
          { type: "audio", title: "录音" },
          { type: "supplement", title: "补充说明" },
        ],
      },
    });

    const groups = await caller.customerGroup.list();
    const listed = groups.find(item => item.id === group.id);
    expect(listed?.visitCount).toBe(1);
    expect(groups).toHaveLength(1);
  });
});

describe("customerGroup.list orphan backfill", () => {
  it("reuses an existing normalized group and stays idempotent across repeated calls", async () => {
    const user = createUser("admin", "orphan-admin");
    const caller = callerFor(user);

    // seed 已建好同名分组：list 的兜底逻辑必须复用它，而不是再建一个。
    const seededGroup = createGroup("演示制造企业");
    createVisit({ groupId: seededGroup.id, name: "演示制造企业" });

    // 两个孤立拜访：一个与已建分组同名（带空格差异），一个没有分组。
    const spacedVisit = createVisit({ name: " 演示制造企业 ", groupId: null });
    createVisit({ name: "演示零售企业", groupId: null });

    const first = await caller.customerGroup.list();
    expect(first).toHaveLength(2);

    const linkedRows = await db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.name, "演示零售企业"));
    expect(linkedRows).toHaveLength(1);
    expect(linkedRows[0].customerGroupId).not.toBeNull();

    const cnRow = await db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.id, spacedVisit.id));
    expect(cnRow[0].customerGroupId).toBe(seededGroup.id);

    const seededListed = first.find(item => item.name === "演示制造企业");
    expect(seededListed?.id).toBe(seededGroup.id);
    expect(seededListed?.visitCount).toBe(2);

    const retailListed = first.find(item => item.name === "演示零售企业");
    expect(retailListed).toBeDefined();
    expect(retailListed?.visitCount).toBe(1);

    const orphanCount = db
      .select()
      .from(schema.customers)
      .all()
      .filter(item => item.customerGroupId == null);
    expect(orphanCount).toHaveLength(0);

    // 第二次调用：分组集合与 id 都不变，证明兜底补建是幂等的。
    const second = await caller.customerGroup.list();
    expect(second.map(item => item.id).sort()).toEqual(
      first.map(item => item.id).sort()
    );
    const counts = second.map(item => {
      if (item.visitCount === undefined) throw new Error("管理员应能查看拜访次数");
      return item.visitCount;
    });
    expect(counts.sort((a, b) => a - b)).toEqual([1, 2]);
  });
});
