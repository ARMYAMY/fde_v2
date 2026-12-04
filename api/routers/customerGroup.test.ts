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
    expect(second.map(item => item.visitCount).sort((a, b) => a - b)).toEqual([
      1, 2,
    ]);
  });
});
