import { afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { build } from "esbuild";
import Database from "better-sqlite3";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

let statements: string[];
const binary = path.join(process.env.FDE_TEST_ROOT!, "actors", "shutdown.mjs");
const children = new Set<ChildProcess>(), connections = new Set<Database.Database>();
beforeAll(async () => {
  statements = await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema));
  await build({ entryPoints: ["tests/support/appShutdownProcess.ts"], outfile: binary, bundle: true,
    packages: "external", platform: "node", format: "esm", target: "node24",
    alias: { "@db": path.resolve("db"), "@contracts": path.resolve("contracts") } });
}, 30_000);
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGKILL"); await exited;
    }
  }
  children.clear();
  for (const connection of connections) connection.close();
  connections.clear();
});
function fixture() {
  const runId = randomUUID(), root = path.resolve(".local/test-runs", runId);
  for (const directory of [root, path.join(root, "files"), path.join(root, "tmp")]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }), { flag: "wx" });
  fs.writeFileSync(path.join(root, "test.env"), "# private shutdown fixture", { flag: "wx" });
  const sqlite = new Database(path.join(root, "fixture.sqlite")); connections.add(sqlite);
  sqlite.pragma("journal_mode=WAL"); sqlite.pragma("foreign_keys=ON");
  for (const statement of statements) sqlite.exec(statement);
  sqlite.exec("CREATE TABLE fixture_effects(business_key TEXT PRIMARY KEY)");
  const now = Math.floor(Date.now() / 1000);
  sqlite.prepare(`INSERT INTO background_jobs(job_type,business_key,payload_json,status,attempts,max_attempts,available_at,created_at,updated_at)
    VALUES ('shutdown_fixture','shutdown-job','{}','pending',0,5,?,?,?)`).run(now, now, now);
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/local/bin:/usr/bin:/bin", HOME: process.env.HOME, NODE_ENV: "test",
    APP_SECRET: "test-only-shutdown-fixture-explicit-secret-123456789",
    FDE_TEST_RUN_ID: runId, FDE_TEST_ROOT: root, DATABASE_PATH: path.join(root, "fixture.sqlite"),
    PROJECT_FILE_ROOT: path.join(root, "files"), DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TMPDIR: path.join(root, "tmp"), TEMP: path.join(root, "tmp"), TMP: path.join(root, "tmp"),
    LLM_MOCK: "1", LLM_BASE_URL: "http://127.0.0.1:1", GITHUB_API_BASE_URL: "http://127.0.0.1:1",
    FEATURE_PROJECT_MEMORY_WORKER: "false", VISIT_AI_ANALYSIS_ENABLED: "false",
  };
  return { sqlite, env, job: () => sqlite.prepare("SELECT status,attempts,run_token FROM background_jobs").get() };
}
function actor(env: NodeJS.ProcessEnv, mode: "drain" | "timeout" | "resume" | "parser") {
  const child = fork(binary, [JSON.stringify({ mode })], { env, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  children.add(child);
  const messages: string[] = [], watchers = new Set<() => void>();
  let exited = false;
  const exit = new Promise<number | null>(resolve => child.once("exit", code => {
    exited = true; resolve(code); for (const wake of watchers) wake();
  }));
  child.stderr!.resume();
  child.on("message", message => {
    messages.push((message as { kind: string }).kind); for (const wake of watchers) wake();
  });
  const wait = (kind: string) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { watchers.delete(check); reject(Error("SHUTDOWN_FIXTURE_TIMEOUT")); }, 10_000);
    const check = () => {
      if (messages.includes(kind)) { clearTimeout(timer); watchers.delete(check); resolve(); }
      else if (exited) { clearTimeout(timer); watchers.delete(check); reject(Error("SHUTDOWN_FIXTURE_EARLY_EXIT")); }
    };
    watchers.add(check); check();
  });
  return { child, wait, exit, hasExited: () => exited };
}
describe("real process shutdown with durable Workspace jobs", () => {
  it("SIGTERM cancels an owned parser, persists the queue failure, and exits zero after cleanup", async () => {
    const f = fixture(), root = f.env.FDE_TEST_ROOT!;
    const workerPath = path.join(root, "blocked-parser.mjs"), pidPath = path.join(root, "parser-pid");
    fs.writeFileSync(workerPath, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid)); setInterval(()=>{},1000);`);
    const worker = actor({ ...f.env, PROJECT_DOCUMENT_PARSER_PATH: workerPath }, "parser");
    await worker.wait("parser-ready");
    const parserPid = Number(fs.readFileSync(pidPath, "utf8"));
    worker.child.kill("SIGTERM");
    expect(await worker.exit).toBe(0);
    expect(() => process.kill(parserPid, 0)).toThrow();
    expect(f.job()).toMatchObject({ status: "pending", attempts: 1, run_token: null });
    expect(f.sqlite.prepare("SELECT last_error FROM background_jobs").get())
      .toEqual({ last_error: "DOCUMENT_PARSE_ABORTED" });
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM fixture_effects").get()).toEqual({ n: 1 });
  }, 20_000);
  it("SIGTERM waits for in-flight persistence, then exits once with the job done", async () => {
    const f = fixture(), worker = actor(f.env, "drain");
    await worker.wait("running");
    worker.child.kill("SIGTERM"); await worker.wait("stopping");
    expect(worker.hasExited()).toBe(false);
    expect(f.job()).toMatchObject({ status: "running", attempts: 1 });
    worker.child.send({ kind: "release" });
    expect(await worker.exit).toBe(0);
    expect(f.job()).toMatchObject({ status: "done", attempts: 1, run_token: null });
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM fixture_effects").get()).toEqual({ n: 1 });
  }, 20_000);
  it("a bounded timeout exits nonzero, preserves the lease, and a fresh process recovers expired work once", async () => {
    const f = fixture(), blocked = actor(f.env, "timeout");
    await blocked.wait("running");
    blocked.child.kill("SIGTERM"); await blocked.wait("stopping");
    expect(await blocked.exit).toBe(1);
    expect(f.job()).toMatchObject({ status: "running", attempts: 1 });
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM fixture_effects").get()).toEqual({ n: 0 });
    // Expire only this fixture's lock. Production timeout/lease values are unchanged.
    f.sqlite.prepare("UPDATE background_jobs SET locked_at=0").run();
    const recovered = actor(f.env, "resume"); await recovered.wait("completed");
    recovered.child.kill("SIGTERM");
    expect(await recovered.exit).toBe(0);
    expect(f.job()).toMatchObject({ status: "done", attempts: 2, run_token: null });
    expect(f.sqlite.prepare("SELECT count(*) AS n FROM fixture_effects").get()).toEqual({ n: 1 });
  }, 20_000);
});
