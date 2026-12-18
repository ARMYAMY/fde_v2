import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { env } from "../../api/lib/env";
import { getExportHistoryBody } from "../../api/application/project/exportAiHistory";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "export-ai-history.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return { ...actual, env: { ...actual.env, featureProjectMemoryAi: true, projectMemoryAiAudience: "owners" } };
});

const db = getDb(), sqlite = getSqliteClient();
beforeAll(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length)
    throw Error("Refusing a populated test database");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT history_fixture"));
afterEach(() => {
  sqlite.exec("ROLLBACK TO history_fixture; RELEASE history_fixture");
  Object.assign(env, { featureProjectMemoryAi: true, projectMemoryAiAudience: "owners" });
  vi.restoreAllMocks();
});
afterAll(() => sqlite.close());

function fixture() {
  const [owner, member, observer, outsider, admin] = ["owner", "member", "observer", "outsider", "admin"].map(username =>
    db.insert(schema.users).values({ username, displayName: "合成-" + username, status: "approved",
      passwordHash: "unused", role: username === "admin" ? "admin" : "user" }).returning().get());
  const group = db.insert(schema.customerGroups).values({ name: "Synthetic", normalizedName: "synthetic" }).returning().get();
  const [project, other] = ["history", "outside"].map(code => db.insert(schema.projects).values({
    code, name: code, accessLevel: "restricted", ownerUserId: owner.id, customerGroupId: group.id,
  }).returning().get());
  const projectId = project.id;
  for (const person of [owner, member, observer]) db.insert(schema.projectMembers).values({
    projectId, userId: person.id, role: person === owner ? "owner" : person === observer ? "observer" : "developer",
    createdBy: owner.id,
  }).run();
  const [source, foreign] = [project, other].map(row => db.insert(schema.sourceDocuments).values({
    projectId: row.id, customerGroupId: group.id, sourceType: "file", title: row.code + ".txt",
    contentText: "PRIVATE-TEXT", storageKey: "PRIVATE-PATH", createdBy: owner.id, occurredAt: new Date(),
  }).returning().get());
  const batch = (inputHash: string, id = projectId, createdAt = new Date("2026-01-01T00:00:00Z")) =>
    db.insert(schema.projectAiRuns).values({ projectId: id, createdAt, inputHash, createdBy: member.id,
      model: "PRIVATE-MODEL", promptVersion: "PRIVATE-PROMPT", sourceScopeJson: [source.id, foreign.id, source.id],
      status: "done" }).returning().get();
  const add = (aiRunId: number, title: string, patch: Partial<typeof schema.projectAiCandidates.$inferInsert> = {}) =>
    db.insert(schema.projectAiCandidates).values({ projectId, aiRunId, sourceDocumentId: source.id, status: "rejected",
      candidateType: "requirement", evidenceQuote: "PRIVATE-QUOTE", evidenceLocatorJson: { key: "PRIVATE-LOCATOR" },
      dedupeKey: title, payloadJson: { title, evidenceQuote: "PRIVATE-QUOTE", token: "PRIVATE-TOKEN" },
      reviewedBy: owner.id, reviewedAt: new Date("2026-01-02T12:34:56Z"), ...patch,
    }).returning().get();
  const input = { projectId, history: true };
  return { batch, add, source, foreign, owner, member, outsider, observer, admin, input, other,
    body: (actor = owner) => getExportHistoryBody(actor, input) };
}

it("keeps every processed candidate exactly once over three pages with stable run and id ties", () => {
  const { batch, add, body, member } = fixture();
  const first = batch("a"), recent = batch("b"), old = batch("c", undefined, new Date("2025-12-31"));
  const oldest = add(old.id, "older");
  const ids: number[] = [];
  for (let i = 0; i < 205; i++) ids.push(add(first.id, "entry-" + i).id);
  const newest = add(recent.id, "recent");
  add(first.id, "PRIVATE-PENDING", { status: "pending" });
  const calls = vi.spyOn(globalThis, "fetch");
  const changes = () => sqlite.prepare("SELECT total_changes() AS n").get();
  const before = changes();
  const result = body();
  expect(body(member)).toBe(result);
  expect(changes()).toEqual(before);
  expect(calls).not.toHaveBeenCalled();
  expect(result.match(/^### 整理批次 #\d+/gm)).toEqual([recent, first, old].map(row => "### 整理批次 #" + row.id));
  expect([...result.matchAll(/^#### 建议 #(\d+)/gm)].map(match => Number(match[1])))
    .toEqual([newest.id, ...ids.reverse(), oldest.id]);
  expect(result).not.toMatch(/PRIVATE|outside/);
});

it("uses saved confirmation content only, retains recycled history and does not restore raw material", () => {
  const { batch, add, source, body } = fixture();
  const run = batch("batch");
  add(run.id, "拒绝前原建议", { reviewReason: "合成原因" });
  add(run.id, "人工改写", { status: "accepted", targetMode: "confirm",
    acceptedEntityType: "requirement", acceptedEntityId: 42 });
  db.update(schema.sourceDocuments).set({ archivedAt: new Date() }).where(eq(schema.sourceDocuments.id, source.id)).run();
  const result = body();
  for (const value of ["history.txt（来源已归档）", "整理发起人：合成-member", "确认人员：合成-owner",
    "2026-01-02T12:34:56.000Z", "需求 #42", "确认说明：合成原因", "未采用", "已采用"]) expect(result).toContain(value);
  const [, accepted, rejected] = result.split("#### 建议");
  expect(accepted.split("**人工确认结果**")[0]).toContain("未单独保存");
  expect(accepted.split("**人工确认结果**")[0]).not.toContain("人工改写");
  expect(accepted.split("**人工确认结果**")[1]).toContain("人工改写");
  expect(rejected.split("**人工确认结果**")[0]).toContain("拒绝前原建议");
  expect(result).not.toMatch(/PRIVATE|outside/);
});

it("never follows a foreign run/source or missing purged source, and skips the unselected path", () => {
  const { batch, add, body, other, foreign, input, owner } = fixture();
  expect(body()).toBe("暂无记录");
  const run = batch("run");
  add(run.id, "wrong-payload", { payloadJson: { sourceDocumentId: foreign.id, title: "wrong" } });
  add(run.id, "wrong-source", { sourceDocumentId: foreign.id });
  add(batch("other", other.id).id, "wrong-run");
  add(run.id, "wrong-project", { projectId: other.id });
  // Purge normally blocks AI references. Simulate a dangling legacy reference in this rolled-back fixture.
  sqlite.exec("PRAGMA defer_foreign_keys = ON");
  add(run.id, "missing-source", { sourceDocumentId: 99999 });
  expect(body()).toBe("暂无记录");
  sqlite.exec("ALTER TABLE project_ai_candidates RENAME TO missing_history");
  expect(getExportHistoryBody(owner, { ...input, history: false })).toBe("");
  expect(body).toThrow("读取 AI 整理历史失败");
});

it("checks current membership, confidential scope, account and the same AI audience as the queue", () => {
  const { batch, add, body, observer, outsider, admin, member, input } = fixture();
  add(batch("b").id, "visible");
  expect(body(admin)).toBe(body(member));
  expect(() => body(observer)).toThrow();
  expect(() => body({ ...outsider, role: "admin" })).toThrow();
  Object.assign(env, { projectMemoryAiAudience: "admin" });
  expect(() => body(member)).toThrow("仅向管理员");
  expect(body(admin)).toContain("visible");
  Object.assign(env, { projectMemoryAiAudience: "owners" });
  db.update(schema.projects).set({ accessLevel: "confidential" }).where(eq(schema.projects.id, input.projectId)).run();
  expect(() => body(member)).toThrow();
  db.update(schema.projectMembers).set({ canViewConfidential: 1 }).where(eq(schema.projectMembers.userId, member.id)).run();
  expect(body(member)).toContain("visible");
  db.update(schema.projectMembers).set({ leftAt: new Date() }).where(eq(schema.projectMembers.userId, member.id)).run();
  expect(() => body(member)).toThrow();
  db.update(schema.users).set({ status: "disabled" }).where(eq(schema.users.id, admin.id)).run();
  expect(() => body(admin)).toThrow("账号不可用");
  Object.assign(env, { featureProjectMemoryAi: false });
  expect(body).toThrow("当前未启用");
});
