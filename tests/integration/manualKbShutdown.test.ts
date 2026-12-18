import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { createServer, request, type Server, type ServerResponse, type ClientRequest } from "node:http";
import { build } from "esbuild";
import Database from "better-sqlite3";
import { afterEach, beforeAll, expect, it } from "vitest";
import { initializeDatabase, readBootstrapBundle } from "../../db/bootstrap/initialize";
import { fixtureFetch } from "../support/setup";

const actorPath = path.join(process.env.FDE_TEST_ROOT!, "actors", "manual-kb-shutdown.mjs");
const children = new Set<ChildProcess>(), servers = new Set<Server>(), requests = new Set<ClientRequest>();
const databases = new Set<Database.Database>();
beforeAll(async () => {
  await build({ entryPoints: ["tests/support/manualKbShutdownProcess.ts"], outfile: actorPath,
    bundle: true, packages: "external", platform: "node", format: "esm", target: "node24",
    alias: { "@db": path.resolve("db"), "@contracts": path.resolve("contracts"), "@": path.resolve("src") },
    banner: { js: 'import { createRequire as fixtureRequire } from "node:module"; const require = fixtureRequire(import.meta.url);' } });
}, 30_000);
afterEach(async () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGKILL"); await exited;
  }
  children.clear();
  for (const req of requests) req.destroy(); requests.clear();
  for (const server of servers) {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
  servers.clear(); for (const db of databases) db.close(); databases.clear();
});

async function fixture() {
  const runId = randomUUID(), root = path.resolve(".local/test-runs", runId);
  for (const dir of [root, path.join(root, "files"), path.join(root, "tmp")]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(root, "run.json"), JSON.stringify({ runId, purpose: "fde-test-fixtures-only" }), { flag: "wx" });
  fs.writeFileSync(path.join(root, "test.env"), "# FDE fixture environment only", { flag: "wx" });
  const filename = path.join(root, "fixture.sqlite"), password = "Synthetic-Manual-KB-Fixture2026!";
  initializeDatabase({ databasePath: filename, bundle: readBootstrapBundle(path.resolve("db/bootstrap")),
    adminUsername: "manual-kb-admin", adminPassword: password });
  const db = new Database(filename); databases.add(db); db.pragma("foreign_keys=ON");
  db.prepare("UPDATE users SET must_change_password=0 WHERE username='manual-kb-admin'").run();
  const owner = (db.prepare("SELECT id FROM users WHERE username='manual-kb-admin'").get() as { id: number }).id;
  const book = Number(db.prepare(`INSERT INTO quote_price_books(name,version,status,currency,rules_json,content_hash,created_by)
    VALUES ('Synthetic book',1,'active','CNY','{}','fixture',?)`).run(owner).lastInsertRowid);
  for (const number of [1, 2]) {
    const quote = Number(db.prepare(`INSERT INTO quotes(quote_no,title,customer_name,owner_user_id,status,currency,
      current_revision_no,total_cents,created_by,created_at,updated_at) VALUES (?,?,?,?,'sent','CNY',1,100,?,?,?)`)
      .run(`FIXTURE-KB-${number}`, "Synthetic service", "Synthetic customer", owner, owner, 1_784_000_000, 1_784_000_000).lastInsertRowid);
    db.prepare(`INSERT INTO quote_revisions(quote_id,revision_no,price_book_id,price_book_version,price_book_hash,pricing_version,
      input_json,breakdown_json,subtotal_cents,discount_cents,tax_cents,total_cents,content_hash,created_by,created_at)
      VALUES (?,1,?,1,'fixture','quote-pricing-v2','{"mode":"product"}','{"lines":[]}',100,0,0,100,'fixture',?,?)`)
      .run(quote, book, owner, 1_784_000_000);
  }
  const responses: Array<{ response: ServerResponse; count: number }> = [];
  let released = false, observed!: () => void;
  const embeddingStarted = new Promise<void>(done => { observed = done; });
  const respond = ({ response, count }: { response: ServerResponse; count: number }) => {
    const body = JSON.stringify({ data: Array.from({ length: count }, () => ({ embedding: Array(8).fill(0.5) })) });
    response.writeHead(200, { "Content-Type": "application/json" }); response.end(body);
  };
  const provider = createServer((req, res) => {
    let body = ""; req.setEncoding("utf8"); req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      expect(req.url).toBe("/v1/embeddings");
      const count = (JSON.parse(body) as { input: string[] }).input.length;
      const item = { response: res, count }; observed();
      if (released) respond(item); else responses.push(item);
    });
  }); servers.add(provider);
  await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
  const providerPort = (provider.address() as { port: number }).port;
  const env: NodeJS.ProcessEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: process.env.HOME, NODE_ENV: "test",
    APP_SECRET: "test-only-manual-kb-fixture-app-secret-2026", FDE_TEST_ROOT: root, FDE_TEST_RUN_ID: runId,
    DATABASE_PATH: filename, PROJECT_FILE_ROOT: path.join(root, "files"), DOTENV_CONFIG_PATH: path.join(root, "test.env"),
    TMPDIR: path.join(root, "tmp"), TEMP: path.join(root, "tmp"), TMP: path.join(root, "tmp"),
    LLM_MOCK: "1", LLM_BASE_URL: "http://127.0.0.1:1", GITHUB_API_BASE_URL: "http://127.0.0.1:1",
    FDE_KB_FIXTURE_PROVIDER_URL: `http://127.0.0.1:${providerPort}`,
    FEATURE_PROJECT_GITHUB_SYNC: "false", FEATURE_PROJECT_MEMORY_SEARCH: "false",
    FEATURE_OPENJIUWEN_KB_SYNC: "false", FEATURE_PROJECT_MEMORY_WORKER: "false", VISIT_AI_ANALYSIS_ENABLED: "false" };
  const child = fork(actorPath, [], { env, execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] }); children.add(child);
  let stdout = "", exited = false;
  child.stdout!.setEncoding("utf8"); child.stdout!.on("data", part => { stdout += part; }); child.stderr!.resume();
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => child.once("exit", (code, signal) => {
    exited = true; done({ code, signal });
  }));
  const messages: Array<{ kind: string; port?: number }> = [];
  child.on("message", message => messages.push(message as { kind: string; port?: number }));
  const wait = async (kind: string) => {
    const deadline = Date.now() + 10_000;
    while (!messages.some(message => message.kind === kind)) {
      if (exited || Date.now() > deadline) throw Error("MANUAL_KB_FIXTURE_NOT_READY");
      await new Promise(done => setTimeout(done, 10));
    }
    return messages.find(message => message.kind === kind)!;
  };
  const port = (await wait("ready")).port!;
  const login = await fixtureFetch(`http://127.0.0.1:${port}/api/trpc/auth.login`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ json: { username: "manual-kb-admin", password } }) });
  expect(login.status).toBe(200);
  const token = ((await login.json()) as { result: { data: { json: { token: string } } } }).result.data.json.token;
  const manual = request({ hostname: "127.0.0.1", port, path: "/api/trpc/openjiuwenKb.syncNow", method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } }); requests.add(manual);
  manual.on("error", () => {}); manual.on("response", res => res.resume()); manual.end(JSON.stringify({ json: { batch: 2 } }));
  await Promise.race([embeddingStarted, new Promise((_, reject) => {
    const timer = setTimeout(() => reject(Error("NO_EMBEDDING_REQUEST")), 10_000); timer.unref();
  })]);
  expect(db.prepare("SELECT status FROM openjiuwen_kb_sync_jobs ORDER BY id").pluck().all()).toEqual(["syncing", "syncing"]);
  manual.destroy(); await wait("manual-client-closed");
  return { child, exit, wait, db, hasExited: () => exited, log: () => stdout,
    release: () => { released = true; for (const item of responses.splice(0)) respond(item); } };
}

it("waits for manual sync persistence after its real HTTP client disconnects, then exits zero", async () => {
  const f = await fixture(); f.child.kill("SIGTERM"); await f.wait("stopping");
  await new Promise(done => setTimeout(done, 100));
  expect(f.hasExited()).toBe(false);
  expect(f.db.prepare("SELECT count(*) n FROM openjiuwen_kb_docs").get()).toEqual({ n: 0 });
  f.release(); expect(await f.exit).toEqual({ code: 0, signal: null });
  expect(f.db.prepare("SELECT status FROM openjiuwen_kb_sync_jobs ORDER BY id").pluck().all()).toEqual(["synced", "synced"]);
  expect(f.db.prepare("SELECT count(*) n FROM openjiuwen_kb_docs").get()).toEqual({ n: 2 });
  expect(f.log()).toContain("APP_SHUTDOWN_STOPPED");
}, 20_000);

it("times out a disconnected manual sync at the unchanged common deadline and never reports STOPPED", async () => {
  const f = await fixture(), started = Date.now(); f.child.kill("SIGTERM"); await f.wait("stopping");
  expect(await f.exit).toEqual({ code: 1, signal: null });
  expect(Date.now() - started).toBeGreaterThanOrEqual(24_000);
  expect(Date.now() - started).toBeLessThan(35_000);
  expect(f.db.prepare("SELECT status FROM openjiuwen_kb_sync_jobs ORDER BY id").pluck().all()).toEqual(["syncing", "syncing"]);
  expect(f.log()).toContain("APP_SHUTDOWN_TIMEOUT"); expect(f.log()).not.toContain("APP_SHUTDOWN_STOPPED");
}, 45_000);
