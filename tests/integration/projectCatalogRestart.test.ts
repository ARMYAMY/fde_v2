import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { build } from "esbuild";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { expect, it } from "vitest";
import * as schema from "@db/schema";

it("preserves catalog changes when the application process restarts", async () => {
  const runId = randomUUID();
  const root = path.resolve(".local/test-runs", runId);
  for (const dir of [root, path.join(root, "files"), path.join(root, "tmp")])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(root, "run.json"),
    JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }),
    { flag: "wx" }
  );
  fs.writeFileSync(
    path.join(root, "test.env"),
    "# FDE fixture environment only",
    { flag: "wx" }
  );
  const database = path.join(root, "fixture.sqlite");
  const sqlite = new Database(database);
  try {
    for (const statement of await generateSQLiteMigration(
      await generateSQLiteDrizzleJson({}),
      await generateSQLiteDrizzleJson(schema)
    ))
      sqlite.exec(statement);
    sqlite.exec(`
      INSERT INTO users (id,username,password_hash,status) VALUES
        (1,'restart-old','synthetic','approved'), (2,'restart-new','synthetic','approved');
      INSERT INTO customer_groups (id,name,normalized_name) VALUES (1,'合成客户','restart');
      INSERT INTO stages (id,name,stage_type) VALUES (1,'程序开发','project');
      INSERT INTO projects (id,code,customer_group_id,name,business_type,owner_user_id)
        VALUES (1,'RESTART-1',1,'合成项目','project',1);
      INSERT INTO project_members (project_id,user_id,role,can_view_confidential,created_by)
        VALUES (1,1,'owner',1,1);
    `);
  } finally {
    sqlite.close();
  }

  const binary = path.join(root, "restart-actor.mjs");
  await build({
    entryPoints: ["tests/support/projectCatalogRestartActor.ts"],
    outfile: binary,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "node24",
    alias: {
      "@db": path.resolve("db"),
      "@contracts": path.resolve("contracts"),
    },
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const env = {
    ...process.env,
    FDE_TEST_RUN_ID: runId,
    FDE_TEST_ROOT: root,
    DATABASE_PATH: database,
    PROJECT_FILE_ROOT: path.join(root, "files"),
    DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
    TMPDIR: path.join(root, "tmp"),
  };
  const invoke = (action: string) => {
    const result = spawnSync(process.execPath, [binary, action], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw Error(`Restart actor failed: ${result.stderr}`);
    const line = result.stdout.trim().split("\n").at(-1);
    if (!line) throw Error("Restart actor produced no result");
    return JSON.parse(line);
  };
  const expected = {
    ownerUserId: 2,
    stageId: 1,
    status: "active",
    isBlocked: 1,
    version: 10,
    techStack: {
      version: 1,
      rows: [
        { id: "18400000-0000-4000-8000-000000000002", item: "后端", selection: "Node", version: "24", purpose: "接口" },
        { id: "18400000-0000-4000-8000-000000000001", item: "数据库", selection: "", version: "", purpose: "" },
      ],
    },
    keyItems: ["重启事项一", "重启事项二"],
    overview: Object.fromEntries(["background", "objective", "scope", "acceptance"].map(field => [field,"重启验收-"+field])),
    canManage: true,
    previousCanManage: false,
    members: [1, 2],
  };
  expect(invoke("write")).toEqual(expected);
  expect(invoke("read")).toEqual(expected);
}, 60_000);
