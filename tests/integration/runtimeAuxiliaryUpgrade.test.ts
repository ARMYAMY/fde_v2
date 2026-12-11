import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { initializeDatabase, readBootstrapBundle, structureFingerprint, upgradeDatabase, verifyDatabase, type BootstrapBundle } from "../../db/bootstrap/initialize";
import { migrateOpenJiuwenCalls } from "../../db/openjiuwen-call-schema";
import { migrateQuoteAgent } from "../../db/quote-agent-schema";

const current = () => readBootstrapBundle(path.resolve("db/bootstrap"));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const objects = ["openjiuwen_agent_calls", "oj_calls_created_idx", "oj_calls_status_idx", "oj_calls_channel_idx", "oj_calls_source_id_idx", "quote_agent_tokens", "idx_quote_agent_tokens_user", "quote_agent_simulation_limits"];
function historical(file: string): BootstrapBundle {
  const bytes = fs.readFileSync(path.resolve("tests/fixtures", file));
  const manifest = JSON.parse(bytes.toString());
  return { manifest, manifestSha256: hash(bytes), steps: manifest.steps.map((step: BootstrapBundle["steps"][number]) => ({ ...step, sql: fs.readFileSync(path.resolve("db/bootstrap", step.file), "utf8") })) };
}
function fixture(origin: BootstrapBundle) {
  const dir = path.join(process.env.FDE_TEST_ROOT!, "runtime-auxiliary-upgrade", randomUUID());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "fixture.sqlite");
  initializeDatabase({ databasePath: file, bundle: origin, adminUsername: "auxiliary-admin", adminPassword: "Synthetic-Auxiliary-2026!" });
  return file;
}
function open<T>(file: string, action: (db: Database.Database) => T): T {
  const db = new Database(file, { fileMustExist: true });
  try { return action(db); } finally { db.close(); }
}
// Obtain the exact legacy DDL and receipts from the real unmarked initialization
// entry points, rather than copying the new migration under test into the fixture.
function installLegacyRuntime(db: Database.Database, kind: "none" | "audit" | "tokens" | "both") {
  if (kind === "none") return;
  const legacy = new Database(":memory:");
  try {
    legacy.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE schema_migrations(id TEXT PRIMARY KEY,applied_at INTEGER NOT NULL DEFAULT(unixepoch()))");
    if (kind === "audit" || kind === "both") migrateOpenJiuwenCalls(legacy);
    if (kind === "tokens" || kind === "both") migrateQuoteAgent(legacy);
    const rows = legacy.prepare("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC,name").all() as { name: string; sql: string }[];
    for (const row of rows) if (objects.includes(row.name)) db.exec(row.sql);
    const receipts = legacy.prepare("SELECT id,applied_at FROM schema_migrations").all() as { id: string; applied_at: number }[];
    for (const receipt of receipts) db.prepare("INSERT INTO schema_migrations(id,applied_at) VALUES(?,?)").run(receipt.id, receipt.applied_at);
  } finally { legacy.close(); }
  const userId = db.prepare("SELECT id FROM users LIMIT 1").pluck().get();
  if (kind === "audit" || kind === "both") db.exec("INSERT INTO openjiuwen_agent_calls(request_id,short_code,status,latency_ms,created_at_ms,source) VALUES('synthetic-legacy','synthetic','success',1,1,'test')");
  if (kind === "tokens" || kind === "both") {
    db.prepare("INSERT INTO quote_agent_tokens(user_id,name,token_hash,prefix,token_version) VALUES(?,'Synthetic fixture',?,'fixture',1)").run(userId, "1".repeat(64));
    db.prepare("INSERT INTO quote_agent_simulation_limits VALUES(?,1,2,3,4)").run(userId);
  }
}
function data(file: string) {
  return open(file, db => Object.fromEntries(["users", "openjiuwen_agent_calls", "quote_agent_tokens", "quote_agent_simulation_limits"]
    .filter(table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
    .map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])));
}

for (const source of ["bootstrap-quote-contract-20261209.json", "bootstrap-customer-material-organization-20261210.json"]) {
  it.each(["none", "audit", "tokens", "both"] as const)(`upgrades ${source} after %s runtime initialization without losing rows or identity`, kind => {
    const origin = historical(source), file = fixture(origin);
    open(file, db => installLegacyRuntime(db, kind));
    const before = data(file), marker = fs.readFileSync(`${file}.fde-bootstrap.json`);
    const history = open(file, db => db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all());
    expect(verifyDatabase(file, origin).status).toBe("verified");
    expect(upgradeDatabase(file, current()).status).toBe("upgraded");
    expect(data(file)).toMatchObject(before);
    expect(fs.readFileSync(`${file}.fde-bootstrap.json`)).toEqual(marker);
    expect(open(file, db => db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all()).slice(0, origin.steps.length)).toEqual(history);
    const schema = open(file, structureFingerprint);
    expect(upgradeDatabase(file, current()).status).toBe("verified");
    open(file, db => { migrateOpenJiuwenCalls(db); migrateQuoteAgent(db); });
    expect(open(file, structureFingerprint)).toBe(schema);
    expect(data(file)).toMatchObject(before);
    expect(verifyDatabase(file, current()).extraObjects).toEqual([]);
  });
}

it("initializes the auxiliary schema and receipts before real managed runtime entry points are used", () => {
  const file = fixture(current());
  const before = open(file, structureFingerprint);
  open(file, db => { migrateOpenJiuwenCalls(db); migrateQuoteAgent(db); });
  expect(open(file, structureFingerprint)).toBe(before);
  expect(verifyDatabase(file, current()).extraObjects).toEqual([]);
});

it.each(["unknown-table", "changed-token-definition"])("refuses %s before migration without changing the database or sidecar", problem => {
  const file = fixture(historical("bootstrap-quote-contract-20261209.json"));
  open(file, db => {
    installLegacyRuntime(db, "both");
    db.exec(problem === "unknown-table" ? "CREATE TABLE unknown_auxiliary(payload TEXT)" : "ALTER TABLE quote_agent_tokens ADD COLUMN unexpected TEXT");
  });
  const before = hash(fs.readFileSync(file)), marker = fs.readFileSync(`${file}.fde-bootstrap.json`);
  expect(() => upgradeDatabase(file, current())).toThrow("BOOTSTRAP_STRUCTURE_MISMATCH");
  expect(hash(fs.readFileSync(file))).toBe(before);
  expect(fs.readFileSync(`${file}.fde-bootstrap.json`)).toEqual(marker);
});

it("refuses incomplete managed runtime receipts instead of repairing them during a request", () => {
  const file = fixture(current());
  open(file, db => db.prepare("DELETE FROM schema_migrations WHERE id=?").run("20261120_openjiuwen_calls_source_idx_v4"));
  const before = hash(fs.readFileSync(file));
  expect(() => verifyDatabase(file, current())).toThrow("BOOTSTRAP_RUNTIME_HISTORY_MISMATCH");
  expect(() => open(file, migrateOpenJiuwenCalls)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(hash(fs.readFileSync(file))).toBe(before);
});
