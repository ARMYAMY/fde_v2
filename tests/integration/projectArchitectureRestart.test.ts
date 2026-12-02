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

it("keeps the published architecture and immutable original across application process restart", async () => {
  const runId = randomUUID(),
    root = path.resolve(".local/test-runs", runId);
  for (const dir of [root, path.join(root, "files"), path.join(root, "tmp")])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(root, "run.json"),
    JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }),
    { flag: "wx" }
  );
  fs.writeFileSync(
    path.join(root, "test.env"),
    "# Synthetic architecture fixture only",
    { flag: "wx" }
  );
  const database = path.join(root, "fixture.sqlite"),
    db = new Database(database);
  try {
    for (const sql of await generateSQLiteMigration(
      await generateSQLiteDrizzleJson({}),
      await generateSQLiteDrizzleJson(schema)
    ))
      db.exec(sql);
    db.exec(`INSERT INTO users(id,username,password_hash,status,role) VALUES(1,'arch-restart','fixture','approved','user');
      INSERT INTO customer_groups(id,name,normalized_name) VALUES(1,'Synthetic','arch-restart');
      INSERT INTO projects(id,code,name,customer_group_id,owner_user_id) VALUES(1,'ARCH-RESTART','Architecture restart',1,1);
      INSERT INTO project_members(project_id,user_id,role,created_by) VALUES(1,1,'owner',1);`);
  } finally {
    db.close();
  }
  const binary = path.join(root, "actor.mjs");
  await build({
    entryPoints: ["tests/support/projectArchitectureRestartActor.ts"],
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
      js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);",
    },
  });
  const invoke = (action: string) => {
    const result = spawnSync(process.execPath, [binary, action], {
      encoding: "utf8",
      timeout: 30000,
      env: {
        ...process.env,
        FDE_TEST_RUN_ID: runId,
        FDE_TEST_ROOT: root,
        DATABASE_PATH: database,
        PROJECT_FILE_ROOT: path.join(root, "files"),
        DOTENV_CONFIG_PATH: path.join(root, "test.env"),
        TEMP: path.join(root, "tmp"),
        TMP: path.join(root, "tmp"),
        TMPDIR: path.join(root, "tmp"),
      },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout.trim().split("\n").at(-1)!);
  };
  const expected = {
    version: 1,
    names: ["restart.png"],
    bytes: Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        "base64"
      )
    ),
  };
  expect(invoke("write")).toEqual(expected);
  expect(invoke("read")).toEqual(expected);
}, 60000);
