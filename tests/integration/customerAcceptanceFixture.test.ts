import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { afterEach, beforeAll, expect, it } from "vitest";
import * as schema from "@db/schema";
import { customerFixture as fixture } from "../../scripts/acceptance/customerFixture";
import type { CustomerFixtureIds } from "../../scripts/acceptance/loadCustomerFixture";

let statements: string[];
const databases: Database.Database[] = [];
beforeAll(async () => {
  statements = await generateSQLiteMigration(
    await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema),
  );
});
afterEach(() => {
  for (const sqlite of databases.splice(0)) sqlite.close();
});

function databaseRows(sqlite: Database.Database) {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name,
    sqlite.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`).all()]));
}

function databaseState(sqlite: Database.Database) {
  return {
    rows: databaseRows(sqlite),
    schema: sqlite.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name, tbl_name, sql").all(),
    journal: sqlite.pragma("journal_mode", { simple: true }),
  };
}

function target() {
  const runId = randomUUID();
  const root = path.resolve(".local/test-runs", runId);
  for (const dir of [root, path.join(root, "files"), path.join(root, "tmp")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }), { flag: "wx" });
  fs.writeFileSync(path.join(root, "test.env"), "# FDE fixture environment only", { flag: "wx" });
  const databasePath = path.join(root, "fixture.sqlite");
  const sqlite = new Database(databasePath);
  databases.push(sqlite);
  sqlite.pragma("foreign_keys = ON");
  for (const statement of statements) sqlite.exec(statement);
  // Independent material tables belong to migrations, never to API requests.
  for (const name of ["customer-visit-materials.sql", "customer-material-organization.sql"])
    sqlite.exec(fs.readFileSync(path.resolve("db/bootstrap", name), "utf8"));
  sqlite.exec(`
    INSERT INTO users (id, username, password_hash, status, must_change_password) VALUES
      (1, 'fixture-282-owner', 'synthetic-no-login', 'approved', 0),
      (2, 'fixture-282-reader', 'synthetic-no-login', 'approved', 0),
      (3, 'fixture-282-disabled', 'synthetic-no-login', 'disabled', 0),
      (4, 'fixture-282-password-change', 'synthetic-no-login', 'approved', 1);
    INSERT INTO customer_groups (id, name, normalized_name) VALUES (1, '保留的合成客户', 'retained-282');
    INSERT INTO customers (id, slug, name, data, customer_group_id, user_id, summary)
      VALUES (1, 'retained-282-visit', '保留的合成客户', '{}', 1, 2, '人工录入内容必须保留');
    INSERT INTO transcripts (customer_id, content, source) VALUES (1, '保留的合成原稿', 'paste');
    INSERT INTO talk_tracks (customer_id, script) VALUES (1, '保留的人工话术');
    INSERT INTO projects (id, code, name, customer_group_id, owner_user_id)
      VALUES (1, 'RETAINED-282', '保留的合成项目', 1, 2);
    INSERT INTO project_members (project_id, user_id, role, created_by) VALUES (1, 2, 'fde', 2);
  `);
  const env = {
    ...process.env, FDE_TEST_RUN_ID: runId, FDE_TEST_ROOT: root, DATABASE_PATH: databasePath,
    PROJECT_FILE_ROOT: path.join(root, "files"), DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TEMP: path.join(root, "tmp"), TMP: path.join(root, "tmp"), TMPDIR: path.join(root, "tmp"),
  };
  const execute = (args: string[], overrides: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", ...args], {
      env: { ...env, ...overrides }, encoding: "utf8", timeout: 20_000,
    });
    if (result.error) throw result.error;
    return result;
  };
  const invoke = (args = [databasePath, runId, "fixture-282-owner"], overrides: NodeJS.ProcessEnv = {}) =>
    execute(["scripts/acceptance/loadCustomerFixture.ts", ...args], overrides);
  const load = () => {
    const result = invoke();
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout.trim().split("\n").at(-1)!) as CustomerFixtureIds & { reused: boolean };
  };
  return { sqlite, databasePath, runId, env, execute, invoke, load };
}

it("reuses the same persisted identities and relationships across two independent loader sessions", async () => {
  const f = target();
  const existing = databaseRows(f.sqlite);
  const first = f.load();
  expect(first.reused).toBe(false);
  const afterFirst = databaseRows(f.sqlite);
  for (const [table, rows] of Object.entries(existing)) {
    for (const row of rows) expect(afterFirst[table], `existing ${table} row`).toContainEqual(row);
  }
  expect(f.load()).toEqual({ ...first, reused: true });
  expect(databaseRows(f.sqlite)).toEqual(afterFirst);
  expect(f.sqlite.prepare("SELECT id FROM customers WHERE customer_group_id = ? ORDER BY id").all(first.groupId))
    .toEqual([{ id: first.savedVisitId }, { id: first.pendingVisitId }]);
  expect(f.sqlite.prepare("SELECT id FROM customers WHERE customer_group_id = ?").all(first.emptyGroupId)).toEqual([]);
  expect(f.sqlite.prepare("SELECT id, customer_group_id, owner_user_id FROM projects WHERE id = ?").get(first.projectId))
    .toEqual({ id: first.projectId, customer_group_id: first.groupId, owner_user_id: 1 });
  expect(f.sqlite.prepare("SELECT * FROM analysis_tasks").all()).toEqual([]);
  expect(f.sqlite.pragma("foreign_key_check")).toEqual([]);

  // A fresh application process reads the real rows via protected production procedures.
  // Only the parent-created synthetic account is used; no business service is replaced.
  const read = f.execute(["--input-type=module", "--eval", `
    const { assertTestEnvironment } = await import('./tests/support/environment.ts');
    assertTestEnvironment(process.env, process.cwd());
    const { appRouter } = await import('./api/router.ts');
    const { getSqliteClient } = await import('./api/queries/connection.ts');
    const sqlite = getSqliteClient();
    const ids = ${JSON.stringify(first)};
    const api = id => appRouter.createCaller({ req: new Request('http://fixture.invalid'), resHeaders: new Headers(),
      user: sqlite.prepare('SELECT id,username,display_name AS displayName,role FROM users WHERE id = ?').get(id) });
    const owner = api(1), reader = api(2);
    const denied = async work => { try { await work(); return 'allowed'; } catch (error) { return error.code; } };
    console.log(JSON.stringify({
      empty: await owner.customerGroup.getMaster({ groupId: ids.emptyGroupId }),
      master: await owner.customerGroup.getMaster({ groupId: ids.groupId }),
      material: await owner.customer.getVisitMaterials({ visitId: ids.pendingVisitId }),
      transcript: await owner.visitAnalysis.transcript({ customerId: ids.savedVisitId }),
      project: await owner.project.get({ projectId: ids.projectId }),
      deniedMaterial: await denied(() => reader.customer.getVisitMaterials({ visitId: ids.pendingVisitId })),
      deniedTranscript: await denied(() => reader.visitAnalysis.transcript({ customerId: ids.savedVisitId })),
      deniedProject: await denied(() => reader.project.get({ projectId: ids.projectId })),
      deniedWrite: await denied(() => reader.aggregate.createTalkTrack({ customerId: ids.savedVisitId, script: '未经授权' })),
    }));
    sqlite.close();
  `]);
  expect(read.status, read.stderr).toBe(0);
  const result = JSON.parse(read.stdout.trim().split("\n").at(-1)!);
  expect(result.empty.visits).toEqual([]);
  expect(result.master.visits).toHaveLength(2);
  expect(result.material).toMatchObject({ version: 1, content: fixture.pendingOriginal });
  expect(result.transcript).toMatchObject({ found: true, content: fixture.oldOriginal });
  expect(result.project.project).toMatchObject({ id: first.projectId, customerGroupId: first.groupId });
  expect(result.deniedMaterial).toBe("FORBIDDEN");
  expect(result.deniedTranscript).toBe("FORBIDDEN");
  expect(result.deniedProject).toBe("NOT_FOUND");
  expect(result.deniedWrite).toBe("FORBIDDEN");
  expect(databaseRows(f.sqlite)).toEqual(afterFirst);
}, 60_000);

it("rolls back a late real SQLite failure and retries without duplicate or partial relationships", () => {
  const f = target();
  const before = databaseRows(f.sqlite);
  f.sqlite.exec("CREATE TRIGGER fail_acceptance_project BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'fixture-282-project-failure'); END");
  const failure = f.invoke();
  expect(failure.status).toBe(1);
  expect(failure.stderr).toContain("fixture-282-project-failure");
  const after = databaseRows(f.sqlite);
  for (const [table, rows] of Object.entries(before)) expect(after[table]).toEqual(rows);
  expect(after.fde_acceptance_fixtures).toBeUndefined();
  f.sqlite.exec("DROP TRIGGER fail_acceptance_project");
  const loaded = f.load();
  expect(f.load()).toEqual({ ...loaded, reused: true });
  expect(f.sqlite.prepare("SELECT count(*) AS n FROM customers WHERE customer_group_id = ?").get(loaded.groupId)).toEqual({ n: 2 });
}, 60_000);

it.each(["summary", "material", "child"] as const)("refuses to overwrite a human-edited %s even when the operation key is unchanged", field => {
  const f = target();
  const ids = f.load();
  if (field === "summary") f.sqlite.prepare("UPDATE customers SET summary = ? WHERE id = ?").run("人工改过的合成摘要", ids.savedVisitId);
  else if (field === "material") f.sqlite.prepare("UPDATE customer_visit_materials SET content = ? WHERE visit_id = ?").run("人工改过的合成原文", ids.pendingVisitId);
  else f.sqlite.prepare("INSERT INTO pain_points (customer_id, pain) VALUES (?, ?)").run(ids.savedVisitId, "人工补充的合成痛点");
  const edited = databaseState(f.sqlite);
  const result = f.invoke();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("FIXTURE_CONFLICT");
  expect(databaseState(f.sqlite)).toEqual(edited);
}, 60_000);

it("rejects an occupied stable identity without adopting the existing record", () => {
  const f = target();
  f.sqlite.prepare("INSERT INTO customers (slug, name, data, customer_group_id, user_id) VALUES (?, '其他合成内容', '{}', 1, 2)").run(fixture.savedSlug);
  const before = databaseState(f.sqlite);
  const result = f.invoke();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("FIXTURE_CONFLICT");
  expect(databaseState(f.sqlite)).toEqual(before);
}, 30_000);

it("refuses implicit or mismatched targets and unapproved accounts without creating fixture rows", () => {
  const f = target();
  const before = databaseState(f.sqlite);
  for (const args of [[], ["fixture.sqlite", f.runId, "fixture-282-owner"],
    [f.databasePath, randomUUID(), "fixture-282-owner"], [f.databasePath, f.runId, "fixture-282-disabled"],
    [f.databasePath, f.runId, "fixture-282-password-change"],
    [f.databasePath, f.runId, "missing-282-account"]]) {
    const result = f.invoke(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Usage:|FIXTURE_(TARGET|ACCOUNT)_REFUSED/);
    expect(databaseState(f.sqlite)).toEqual(before);
  }
  expect(f.sqlite.prepare("SELECT count(*) AS n FROM customers").get()).toEqual({ n: 1 });
  expect(f.sqlite.prepare("SELECT count(*) AS n FROM customer_groups").get()).toEqual({ n: 1 });
  expect(f.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fde_acceptance_fixtures'").get()).toBeUndefined();
}, 60_000);

it.each(["unlinked visit", "legacy user"] as const)("refuses a target with a %s before formal services can repair unrelated rows", legacy => {
  const f = target();
  if (legacy === "unlinked visit") f.sqlite.exec("UPDATE customers SET customer_group_id = NULL WHERE id = 1");
  else f.sqlite.exec("UPDATE users SET created_at = 1794096000000 WHERE id = 2");
  const before = databaseState(f.sqlite);
  const result = f.invoke();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("FIXTURE_TARGET_REFUSED");
  expect(databaseState(f.sqlite)).toEqual(before);
}, 30_000);
