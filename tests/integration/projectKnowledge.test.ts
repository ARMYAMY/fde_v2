import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as schema from "@db/schema";
import type { KnowledgeItem, ProjectKnowledgeInput } from "@contracts/projectKnowledge";
import { applyProjectKnowledgeIn } from "../../api/application/project/projectKnowledge";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { appRouter } from "../../api/router";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectSpace: true, featureProjectPlan: true,
    featureProjectMemoryWrite: true, featureProjectDelivery: true } };
});
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(), sqlite = getSqliteClient();
const owner = { id: 1, role: "user" };
const sourceRefs = [{ sourceId: "S2", version: 2, digest: "b".repeat(64) }];
const requirement: KnowledgeItem = {
  candidateKey: "R", kind: "requirement", operation: "create", sourceRefs, value: { title: "订单复核" },
};
function task(requirementRef: { id: number } | { candidateKey: string } = { candidateKey: "R" }): KnowledgeItem {
  return { candidateKey: "T", kind: "task", operation: "create", sourceRefs,
    value: { title: "验证复核记录", requirementRef } };
}
const risk: KnowledgeItem = { candidateKey: "X", kind: "risk", operation: "create",
  sourceRefs, value: { description: "接口延期", ownerUserId: 1 } };

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  for (const sql of await generateSQLiteMigration(empty, await generateSQLiteDrizzleJson(schema))) sqlite.exec(sql);
  sqlite.exec(`
    INSERT INTO users(id, username, password_hash, status) VALUES
      (1,'owner','synthetic','approved'),(2,'member','synthetic','approved'),(3,'outsider','synthetic','approved');
    INSERT INTO customer_groups(id,name,normalized_name) VALUES (41,'合成客户','synthetic');
    INSERT INTO customer_master_profiles(customer_group_id,initial_follower_user_id) VALUES (41,1);
  `);
});
beforeEach(() => { sqlite.exec("SAVEPOINT project_knowledge"); });
afterEach(() => { sqlite.exec("ROLLBACK TO project_knowledge; RELEASE project_knowledge"); });
afterAll(() => { sqlite.close(); });

function input(patch: Partial<ProjectKnowledgeInput> = {}): ProjectKnowledgeInput {
  return { reviewId: randomUUID(), requestId: randomUUID(), customerGroupId: 41,
    target: { kind: "new", name: "合成项目" }, changes: {}, sourceRefs, items: [task(), requirement], ...patch };
}
function apply(data: ProjectKnowledgeInput, actor = owner) {
  return db.transaction(tx => applyProjectKnowledgeIn(tx, actor, data), { behavior: "immediate" });
}
function caller(id: number) {
  return appRouter.createCaller({ req: new Request("http://isolated.test"), resHeaders: new Headers(),
    user: db.select().from(schema.users).where(eq(schema.users.id, id)).get()! });
}
function existing(id: number, version: number) {
  return { kind: "existing" as const, id, version };
}

it("同批先确认 R 再关联 T，第二账号经项目详情、需求、任务和风险查询回读", async () => {
  const data = input({ items: [task(), risk, requirement] });
  const saved = apply(data);
  const { projectId } = saved;
  const [r, t, x] = saved.itemRefs;
  expect(saved).toMatchObject({ version: 3, memoryRevision: 3, slug: null });
  expect(r).toMatchObject({ candidateKey: "R", version: 0 });
  expect(t).toMatchObject({ candidateKey: "T", requirementId: r.id, version: 0 });
  expect(x).toMatchObject({ candidateKey: "X", version: 0 });
  expect(db.select().from(schema.projectMembers).all()).toMatchObject([{ userId: 1, projectId }]);
  expect(db.select().from(schema.sourceDocuments).all()).toHaveLength(0);
  await expect(caller(2).project.get({ projectId })).rejects.toThrow();
  db.insert(schema.projectMembers).values({ projectId, userId: 2, role: "developer", createdBy: 1 }).run();
  const reader = caller(2);
  expect((await reader.project.get({ projectId })).project).toMatchObject({
    customerGroupId: 41, ownerUserId: 1, accessLevel: "restricted", version: 3,
  });
  expect(await reader.requirement.list({ projectId })).toMatchObject([
    { id: r.id, status: "confirmed", title: "订单复核", isManual: false },
  ]);
  expect((await reader.projectPlan.list({ projectId })).unassignedTasks).toMatchObject([
    { id: t.id, requirements: [{ id: r.id }] },
  ]);
  expect(await reader.projectRisk.list({ projectId })).toMatchObject([{ id: x.id, description: "接口延期" }]);
  expect(() => apply(data)).toThrow(/回执/);
  expect(db.select().from(schema.projectPlanItemEvents).all()).toHaveLength(1);
  expect(db.select().from(schema.projectEvents).all()).toHaveLength(4);
  expect(db.select().from(schema.domainOutbox).all()).toHaveLength(4);
  expect(db.select().from(schema.auditLogs).all()).toHaveLength(4);
});

it("原名采纳只返回任务映射，另一会话仍能用原版本改名且只记一次", async () => {
  const saved = apply(input());
  const [r, t] = saved.itemRefs;
  const target = existing(saved.projectId, saved.version);
  const rename = (title: string) => input({ target, items: [{
    candidateKey: "rename", kind: "task", operation: "update", sourceRefs,
    targetRef: { id: t.id }, expectedVersion: t.version, value: { title },
  }] });
  const history = () => ({
    taskEvents: db.select().from(schema.projectPlanItemEvents).all().length,
    projectEvents: db.select().from(schema.projectEvents).all().length,
    audit: db.select().from(schema.auditLogs).all().length,
    outbox: db.select().from(schema.domainOutbox).all().length,
  });
  const before = history();
  const original = db.select().from(schema.projectPlanItems).get();
  const otherSession = rename("确认复核清单");
  const same = apply(rename("验证复核记录"));
  expect(same.itemRefs).toEqual([{ ...t, candidateKey: "rename", requirementId: r.id }]);
  expect(same.version).toBe(saved.version);
  expect(same.memoryRevision).toBe(saved.memoryRevision);
  expect(db.select().from(schema.projectPlanItems).get()).toEqual(original);
  expect(history()).toEqual(before);

  const changed = apply(otherSession);
  expect(changed.itemRefs).toEqual([{ ...t, candidateKey: "rename", version: t.version + 1 }]);
  expect(changed.version).toBe(saved.version + 1);
  expect(changed.memoryRevision).toBe(saved.memoryRevision + 1);
  expect(history()).toEqual({
    taskEvents: before.taskEvents + 1, projectEvents: before.projectEvents + 1,
    audit: before.audit + 1, outbox: before.outbox + 1,
  });
  const list = await caller(owner.id).projectPlan.list({ projectId: saved.projectId });
  expect(list.unassignedTasks).toMatchObject([{ id: t.id, title: "确认复核清单", requirements: [{ id: r.id }] }]);
});

it("任务比较使用规范化字段，忽略确认凭据和未提交值，仍保存 0 和显式清空", () => {
  const saved = apply(input());
  const [r, t] = saved.itemRefs;
  const edit = {
    candidateKey: "edit", kind: "task", operation: "update", sourceRefs,
    targetRef: { id: t.id }, expectedVersion: t.version,
  } as const;
  const target = existing(saved.projectId, saved.version);
  const same = apply(input({ target, items: [{ ...edit, value: {
    title: "  验证复核记录  ", priority: undefined, plannedStartDate: null, ownerUserId: null,
    requirementRef: { id: r.id }, duplicateTitleConfirmation: "a".repeat(64),
  } }] }));
  expect(same.version).toBe(saved.version);
  const changed = apply(input({ target, items: [{ ...edit, value: { title: "验证复核记录", estimatedDays: 0 } }] }));
  expect(db.select().from(schema.projectPlanItems).get()?.estimatedDays).toBe(0);
  const cleared = apply(input({ target: existing(saved.projectId, changed.version), items: [{
    ...edit, expectedVersion: changed.itemRefs[0].version, value: { estimatedDays: null },
  }] }));
  expect(cleared.version).toBe(saved.version + 2);
  expect(db.select().from(schema.projectPlanItems).get()?.estimatedDays).toBeNull();
});

it("提交任务原值仍拒绝无权限、过期版本、错误归属及不可关联的需求", () => {
  const saved = apply(input({ items: [requirement, { ...requirement, candidateKey: "R2", value: { title: "其他需求" } }, task()] }));
  const [r, other, t] = saved.itemRefs;
  const same = (expectedVersion = t.version, id = r.id) => input({
    target: existing(saved.projectId, saved.version), items: [{
      candidateKey: "edit", kind: "task", operation: "update", sourceRefs,
      targetRef: { id: t.id }, expectedVersion, value: { title: "验证复核记录", requirementRef: { id } },
    }],
  });
  expect(() => apply(same(), { id: 2, role: "user" })).toThrow(/无法采纳/);
  expect(() => apply(same(t.version + 1))).toThrow(/已变化/);
  expect(() => apply(same(t.version, other.id))).toThrow(/所属需求/);
  db.update(schema.requirements).set({ status: "delivered" }).where(eq(schema.requirements.id, r.id)).run();
  expect(() => apply(same())).toThrow(/已确认或进行中/);
  expect(db.select().from(schema.projectPlanItems).get()?.version).toBe(t.version);
  expect(db.select().from(schema.projects).get()?.version).toBe(saved.version);
});

it("五项概览含验收标准只记一次，原值不重记，过期更新不覆盖", async () => {
  const changes = { background: "背景", objective: "目标", scope: "范围", acceptance: "验收", currentSituation: "进展" };
  const changeRefs = Object.fromEntries(Object.keys(changes).map(k => [k, { candidateKey: k, sourceRefs }]));
  const { projectId } = apply(input({ changes, changeRefs, items: [] }));
  const target = existing(projectId, 1);
  expect((await caller(1).project.getOverview({ projectId })).project)
    .toMatchObject({ ...changes, version: 1, memoryRevision: 1 });
  expect(apply(input({ target, changes, changeRefs, items: [] })).version).toBe(1);
  const acceptance = input({ target, changes: { acceptance: "新标准" },
    changeRefs: { acceptance: changeRefs.acceptance }, items: [] });
  expect(apply(acceptance)).toMatchObject({ version: 2, memoryRevision: 2 });
  expect(() => apply({ ...acceptance, requestId: randomUUID() })).toThrow();
  expect(db.select().from(schema.projectEvents).all()).toHaveLength(3);
  expect((await caller(1).project.get({ projectId })).project)
    .toMatchObject({ ...changes, acceptance: "新标准", version: 2 });
});

it.each(["proposed", "rejected", "delivered", "deleted", "unknown", "in_progress", "confirmed"])(
  "按知识包入口白名单关联已有需求 %s", status => {
    const { projectId, version, itemRefs } = apply(input({ items: [requirement] }));
    const id = itemRefs[0].id;
    db.update(schema.requirements).set(status === "deleted" ? { deletedAt: new Date() } : { status }).run();
    const save = () => apply(input({ target: existing(projectId, version), items: [task({ id })] }));
    if (status === "confirmed" || status === "in_progress") {
      expect(save().itemRefs[0].requirementId).toBe(id);
    } else {
      expect(save).toThrow();
      expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(0);
      expect(db.select().from(schema.projects).get()?.version).toBe(version);
    }
  }
);

it("拒绝跨项目、错客户、未选键、重复键和冒用管理员", () => {
  const a = apply(input({ items: [requirement] }));
  const b = apply(input({ target: { kind: "new", name: "其他项目" }, items: [risk] }));
  const target = existing(b.projectId, b.version);
  expect(() => apply(input({ target, items: [task({ id: a.itemRefs[0].id })] }))).toThrow();
  expect(() => apply(input({ target, customerGroupId: 99, items: [risk] }))).toThrow();
  expect(() => apply(input({ target, items: [task()] }))).toThrow();
  expect(() => apply(input({ target, items: [risk, risk] }))).toThrow();
  expect(() => apply(input({ target, items: [risk] }), { id: 2, role: "admin" })).toThrow();
  expect(() => apply(input({ target, sourceRefs: [{ ...sourceRefs[0], version: 9 }], items: [risk] }))).toThrow();
  expect(() => apply(input({ target: { kind: "new", name: "越权" } }), { id: 2, role: "admin" })).toThrow();
  expect(db.select().from(schema.projectPlanItems).all()).toHaveLength(0);
});

it("保留正式需求修订，任务不隐式改挂，风险关闭须有应对，末项错误回滚前两项", () => {
  const result = apply(input({ items: [requirement, task(), risk] }));
  const [r, t, x] = result.itemRefs;
  const target = existing(result.projectId, result.version);
  const update = { sourceRefs, operation: "update" as const, expectedVersion: 0 };
  const items: KnowledgeItem[] = [
    { ...update, kind: "requirement", targetRef: { id: r.id }, candidateKey: "R1",
      value: { title: "复核清单", changeReason: "合成确认" } },
    { ...update, kind: "task", targetRef: { id: t.id }, candidateKey: "T1", value: { title: "确认清单" } },
    { ...update, kind: "risk", targetRef: { id: x.id }, candidateKey: "X1", value: { status: "closed" } },
  ];
  expect(() => apply(input({ target, items }))).toThrow(/应对/);
  expect(db.select().from(schema.requirementRevisions).all()).toHaveLength(0);
  expect(db.select().from(schema.projectPlanItems).get()?.title).toBe("验证复核记录");
  items[2] = { ...update, kind: "risk", targetRef: { id: x.id }, candidateKey: "X1",
    value: { status: "closed", note: "联调完成" } };
  const saved = apply(input({ target, items }));
  expect(saved.version).toBe(6);
  expect(db.select().from(schema.requirementRevisions).all()).toMatchObject([{ revision: 1 }]);
  expect(db.select().from(schema.projectRisks).get()).toMatchObject({ mitigation: "联调完成", status: "closed" });
  const latest = existing(result.projectId, saved.version);
  expect(() => apply(input({ target: latest, items }))).toThrow();
  expect(() => apply(input({ target: latest, items: [requirement, {
    ...update, kind: "task", expectedVersion: 1, targetRef: { id: t.id }, candidateKey: "T2",
    value: { title: "改挂", requirementRef: { candidateKey: "R" } },
  }] }))).toThrow(/所属需求/);
  expect(db.select().from(schema.projectTaskRequirementLinks).get()?.requirementId).toBe(r.id);
});

it("联合事务在项目写入后失败，客户、正式记录及事件全部回滚，允许原号重试", () => {
  const data = input({ customerGroupId: 42 });
  const submit = (fail: boolean) => db.transaction(tx => {
    tx.insert(schema.customerGroups).values({ id: 42, name: "新客户", normalizedName: "new" }).run();
    tx.insert(schema.customerMasterProfiles).values({ customerGroupId: 42, initialFollowerUserId: 1 }).run();
    const saved = applyProjectKnowledgeIn(tx, owner, data);
    if (fail) throw new Error("receipt failure");
    return saved;
  });
  expect(() => submit(true)).toThrow("receipt failure");
  expect(db.select().from(schema.customerGroups).all()).toHaveLength(1);
  for (const table of [schema.projects, schema.projectMembers, schema.requirements, schema.projectPlanItems,
    schema.projectPlanItemEvents, schema.projectTaskRequirementLinks, schema.auditLogs, schema.projectEvents,
    schema.domainOutbox]) expect(db.select().from(table).all()).toHaveLength(0);
  expect(submit(false).version).toBe(2);
});

it("权限撤销或风险负责人失效时拒绝写入，保护其他选中内容", () => {
  const saved = apply(input({ items: [requirement] }));
  const target = existing(saved.projectId, saved.version);
  const data = input({ target, items: [{ candidateKey: "X", kind: "risk", operation: "create", sourceRefs,
    value: { description: "测试", ownerUserId: 3 } }] });
  expect(() => apply(data)).toThrow();
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, 1)).run();
  expect(() => apply(input({ target, items: [risk] }))).toThrow();
  expect(db.select().from(schema.projectRisks).all()).toHaveLength(0);
  expect(db.select().from(schema.projects).get()?.version).toBe(saved.version);
});

it("同批任务只推进一轮版本，Outbox 失败后不出现空项目", () => {
  const second: KnowledgeItem = { candidateKey: "T2", kind: "task", operation: "create", sourceRefs,
    value: { title: "复核第二步", requirementRef: { candidateKey: "R" } } };
  const data = input({ items: [task(), second, requirement] });
  sqlite.exec("CREATE TRIGGER reject_batch BEFORE INSERT ON domain_outbox WHEN NEW.event_type = 'project_plan.tasks_created' BEGIN SELECT RAISE(ABORT,'reject batch'); END");
  expect(() => apply(data)).toThrow();
  expect(db.select().from(schema.projects).all()).toHaveLength(0);
  expect(db.select().from(schema.auditLogs).all()).toHaveLength(0);
  sqlite.exec("DROP TRIGGER reject_batch");
  expect(apply(data)).toMatchObject({ version: 2, memoryRevision: 2 });
  expect(db.select().from(schema.projectPlanItems).all().map(t => t.sortOrder)).toEqual([10, 20]);
  expect(db.select().from(schema.projectPlanItemEvents).all()).toHaveLength(2);
});
