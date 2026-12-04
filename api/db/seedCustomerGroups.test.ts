import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

const repoRoot = path.resolve(import.meta.dirname, "../..");

// 临时库必须落在隔离测试根目录内；不要使用仓库默认库或任何共享库。
const state = vi.hoisted(() => {
  const base =
    process.env.FDE_TEST_ROOT || `${process.cwd()}/.local`;
  const runId = process.env.FDE_TEST_RUN_ID || "manual";
  const dir = `${base}/tmp/fresh-seed-${runId}`;
  return { dir, dbPath: `${dir}/fresh.sqlite` };
});

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { mkdirSync } = await import("node:fs");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  mkdirSync(state.dir, { recursive: true });
  const sqlite = new Database(state.dbPath);
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";
import { createProject } from "../services/projectService";

const db = getDb();
const sqlite = getSqliteClient();

function runSeedScript(script: string) {
  const tsxCli = path.join(repoRoot, "node_modules/tsx/dist/cli.mjs");
  execFileSync(process.execPath, [tsxCli, path.join(repoRoot, script)], {
    cwd: repoRoot,
    env: { ...process.env, DATABASE_PATH: state.dbPath },
    stdio: "pipe",
    timeout: 60_000,
  });
}

beforeAll(async () => {
  mkdirSync(state.dir, { recursive: true });
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current))
    sqlite.exec(statement);

  // 与 README 的全新环境初始化步骤一致：先 seed 客户/分组，再 seed 模块数据。
  runSeedScript("db/seed.ts");
  runSeedScript("db/seed-modules.ts");
}, 120_000);

afterAll(() => {
  sqlite.close();
  rmSync(state.dir, { recursive: true, force: true });
});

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

function approvedAdmin(username: string) {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "fixture_hash",
      displayName: username,
      role: "admin",
      status: "approved",
      tokenVersion: 0,
    })
    .returning()
    .get();
}

describe("fresh database initialization", () => {
  it("seeds one reusable customer group per built-in customer and enables project creation", async () => {
    const admin = approvedAdmin("fresh-seed-admin");
    const caller = callerFor(admin);

    const groups = await caller.customerGroup.list();
    expect(groups).toHaveLength(4);
    expect(groups.every(group => group.visitCount === 1)).toBe(true);

    const customers = db.select().from(schema.customers).all();
    expect(customers).toHaveLength(4);
    const groupIds = new Set(groups.map(group => group.id));
    for (const customer of customers) {
      expect(customer.customerGroupId).not.toBeNull();
      expect(groupIds.has(customer.customerGroupId!)).toBe(true);
    }

    // 全新库 seed 后，project.create 所选分组必须真实可用。
    const targetGroup = groups.find(group => group.name === "演示制造企业");
    expect(targetGroup).toBeDefined();
    const project = await createProject(
      { id: admin.id, role: "admin" },
      {
        customerGroupId: targetGroup!.id,
        name: "全新库初始化验证项目",
        businessType: "opportunity",
        ownerUserId: admin.id,
        accessLevel: "internal",
        riskLevel: "low",
      }
    );
    expect(project.customerGroupId).toBe(targetGroup!.id);

    // 重复执行 seed：复用已有分组，不新增分组，已建项目不断链。
    const beforeIds = groups.map(group => group.id).sort((a, b) => a - b);
    runSeedScript("db/seed.ts");

    const afterGroups = await caller.customerGroup.list();
    expect(afterGroups).toHaveLength(4);
    expect(afterGroups.map(group => group.id).sort((a, b) => a - b)).toEqual(
      beforeIds
    );
    expect(afterGroups.every(group => group.visitCount === 1)).toBe(true);
    expect(
      db
        .select()
        .from(schema.customers)
        .all()
        .every(customer => customer.customerGroupId != null)
    ).toBe(true);
    expect(
      db
        .select()
        .from(schema.projects)
        .all()
        .find(row => row.id === project.id)?.customerGroupId
    ).toBe(targetGroup!.id);
  }, 60_000);
});
