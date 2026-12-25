import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";
import { generateBootstrapBaseline } from "../../db/bootstrap/generate";
import { initializeDatabase, readBootstrapBundle, structureFingerprint, verifyDatabase } from "../../db/bootstrap/initialize";

const root = path.join(process.env.FDE_TEST_ROOT!, "database-bootstrap");
const tools = path.join(root, "tools");
const password = "Synthetic-Bootstrap-Fixture2026!";
const adminUsername = "bootstrap-admin";
const source = path.resolve("db/bootstrap");
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const fixture = () => {
  const directory = path.join(root, randomUUID());
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return path.join(directory, "fixture.sqlite");
};
const bundle = () => readBootstrapBundle(source);
function copyBundleTo(directory: string) {
  for (const name of ["manifest.json", ...bundle().steps.map(step => step.file)])
    fs.copyFileSync(path.join(source, name), path.join(directory, name));
}
const initialize = (filename: string) => initializeDatabase({ databasePath: filename, bundle: bundle(),
  adminUsername, adminPassword: password });
function read<T>(filename: string, fn: (db: Database.Database) => T): T {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try { return fn(db); } finally { db.close(); }
}
function cli(filename: string, command = "init", extra: Record<string, string> = {}, entry = tools) {
  const result = spawnSync(process.execPath, [path.join(entry, "cli.mjs"), command], {
    env: { ...process.env, DATABASE_PATH: filename, FDE_BOOTSTRAP_ADMIN_NAME: adminUsername,
      FDE_BOOTSTRAP_ADMIN_PASSWORD: password, ...extra },
    encoding: "utf8", timeout: 30_000, maxBuffer: 512_000,
  });
  if (result.error) throw result.error;
  return result;
}
function migrateRequirementStage(filename: string) {
  const result = spawnSync(process.execPath, [path.join(tools, "requirement-stage.mjs")], {
    env: { ...process.env, DATABASE_PATH: filename }, encoding: "utf8", timeout: 30_000,
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
}
beforeAll(async () => {
  fs.mkdirSync(tools, { recursive: true, mode: 0o700 });
  await build({ entryPoints: { cli: "db/bootstrap/cli.ts", actor: "tests/support/databaseBootstrapActor.ts",
      "legacy/migrate-risk-collaborators": "db/migrate-risk-collaborators.ts",
      "requirement-stage": "db/migrate-requirement-stage.ts" },
    outdir: tools, bundle: true, packages: "external", platform: "node", format: "esm",
    outExtension: { ".js": ".mjs" }, logLevel: "silent",
    banner: { js: 'import { createRequire as bootstrapRequire } from "node:module"; const require = bootstrapRequire(import.meta.url);' },
  });
  copyBundleTo(tools);
  fs.mkdirSync(path.join(tools, "bootstrap"));
  fs.copyFileSync(path.join(source, "risk-collaborators.sql"), path.join(tools, "bootstrap/risk-collaborators.sql"));
});

it("keeps the reviewed SQL baseline synchronized with its declared schema inputs", async () => {
  const generated = await generateBootstrapBaseline(process.cwd());
  expect(generated.steps.map(step => step.file)).toEqual([
    "baseline.sql", "project-architecture-images.sql", "project-tech-stack.sql", "requirement-stage.sql", "requirement-task-deletion.sql", "customer-master-profiles.sql", "task-collaborators.sql", "risk-collaborators.sql", "project-risk-images.sql", "risk-deletion.sql", "library-upload-stage.sql", "access-requests.sql",
  ]);
  for (const { file, sql } of generated.steps) {
    const filename = path.join(source, file);
    const committed = fs.existsSync(filename) ? fs.readFileSync(filename, "utf8") : "";
    if (committed !== sql) {
      // Synthetic DDL only. Identify the exact step to review when schemas change.
      const bytes = Buffer.from(sql);
      if (bytes.length > 256_000) throw Error("Baseline generation output exceeds review bound");
      console.log("FDE_BOOTSTRAP_INPUT " + JSON.stringify({ file, source: generated.source,
        schemaSha256: generated.schemaSha256, sqlSha256: hash(bytes), tables: generated.tables }));
      console.log("FDE_BOOTSTRAP_SQL " + bytes.toString("base64"));
    }
    expect(committed, `Review the CI-generated SQL for ${file}`).toBe(sql);
  }
  const manifest = bundle().manifest;
  expect(manifest.initialSource).toBe(generated.source);
  expect(manifest.schemaSha256).toBe(generated.schemaSha256);
  for (const { file, sql } of generated.steps) {
    expect(manifest.steps).toContainEqual(expect.objectContaining({ kind: "schema", file, sha256: hash(sql) }));
  }
}, 30_000);

it("expands an existing risk database through the packaged personnel migration twice", () => {
  const filename = fixture(); initialize(filename);
  const db = new Database(filename);
  const original = structureFingerprint(db);
  const usersBefore = db.prepare("SELECT * FROM users").all();
  db.exec("DROP TABLE project_risk_collaborators"); db.close();
  for (let i = 0; i < 2; i++) {
    const result = spawnSync(process.execPath, [path.join(tools, "legacy/migrate-risk-collaborators.mjs")], {
      env: { ...process.env, DATABASE_PATH: filename }, encoding: "utf8", timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
  }
  expect(read(filename, structureFingerprint)).toBe(original);
  expect(read(filename, connection => connection.prepare("SELECT * FROM users").all())).toEqual(usersBefore);
});

it("creates a real empty database, all reviewed schema objects, controlled admin and no sample business data", async () => {
  const filename = fixture();
  expect(initialize(filename).status).toBe("initialized");
  const expected = bundle();
  const state = read(filename, db => ({
    users: db.prepare("SELECT username,role,status,source,must_change_password,password_hash FROM users").all(),
    counts: ["customers", "customer_groups", "projects", "access_requests", "knowledge_project_reservations", "knowledge_project_sources", "customer_knowledge_revisions"]
      .map(table => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()),
    stages: db.prepare("SELECT name FROM stages WHERE stage_type='project' ORDER BY \"order\"").pluck().all(),
    history: db.prepare("SELECT id,sha256 FROM fde_bootstrap_steps ORDER BY sequence").all(),
    tables: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all(),
    integrity: db.pragma("quick_check", { simple: true }), foreignKeys: db.pragma("foreign_key_check"),
  }));
  expect(state.users).toEqual([expect.objectContaining({ username: adminUsername, role: "admin", status: "approved",
    source: "local", must_change_password: 1, password_hash: expect.not.stringContaining(password) })]);
  expect(state.counts).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(state.stages).toEqual(["产品定位", "需求分析", "原型设计", "程序开发", "软件测试", "部署上线", "持续迭代"]);
  expect(state.history).toEqual(expected.steps.map(({ id, sha256 }) => ({ id, sha256 })));
  expect(state.integrity).toBe("ok");
  expect(state.foreignKeys).toEqual([]);
  expect(state.tables).toEqual([...(await generateBootstrapBaseline(process.cwd())).tables,
    "schema_migrations", "fde_bootstrap_state", "fde_bootstrap_steps", "quote_estimate_jobs",
    "customer_visit_materials", "customer_visit_material_batches", "customer_visit_material_versions", "customer_visit_material_runs", "customer_visit_analysis_history",
    "library_repositories", "library_repository_receipts", "quote_approval_policy", "quote_approval_assignments", "quote_write_requests", "quote_revision_approvals",
    "quote_contracts", "quote_contract_signed_snapshots", "quote_contract_finalized_snapshots", "quote_contract_ai_reviews",
    "openjiuwen_agent_calls", "quote_agent_tokens", "quote_agent_simulation_limits", "access_requests",
    "knowledge_project_reservations", "knowledge_project_sources", "customer_knowledge_revisions",
    "ai_model_endpoints", "openjiuwen_configs", "openjiuwen_memory_jobs",
    "openjiuwen_kb_docs", "openjiuwen_kb_chunks", "openjiuwen_kb_sync_jobs", "openjiuwen_kb_sync_state"].sort());
  expect(verifyDatabase(filename, expected).status).toBe("verified");
});

it("does not reset changed passwords or erase business records on repeated initialization", () => {
  const filename = fixture(); initialize(filename);
  const db = new Database(filename);
  try { db.exec("UPDATE users SET password_hash='synthetic-later-hash',must_change_password=0; INSERT INTO customer_groups(name,normalized_name) VALUES('Later customer','later customer')"); }
  finally { db.close(); }
  expect(initializeDatabase({ databasePath: filename, bundle: bundle() }).status).toBe("verified");
  expect(read(filename, db => db.prepare("SELECT password_hash,must_change_password FROM users").get()))
    .toEqual({ password_hash: "synthetic-later-hash", must_change_password: 0 });
  expect(read(filename, db => db.prepare("SELECT COUNT(*) FROM customer_groups").pluck().get())).toBe(1);
});

it("creates key-item indexes, foreign keys and required recovery columns from the reviewed baseline", () => {
  const filename = fixture(); initialize(filename);
  read(filename, db => {
    expect(db.pragma("index_list(project_key_items)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idx_project_key_items_key", unique: 1 }),
      expect.objectContaining({ name: "idx_project_key_items_order", unique: 0 }),
    ]));
    for (const [index, columns] of [
      ["idx_project_key_items_key", ["project_id", "key"]],
      ["idx_project_key_items_order", ["project_id", "created_at", "id"]],
    ] as const) {
      expect((db.pragma(`index_info(${index})`) as { name: string }[]).map(row => row.name)).toEqual([...columns]);
    }
    const foreignKeys = db.pragma("foreign_key_list(project_key_items)") as { from: string; table: string; to: string }[];
    expect(foreignKeys.map(row => `${row.from}:${row.table}:${row.to}`).sort()).toEqual([
      "created_by:users:id", "project_id:projects:id", "updated_by:users:id",
    ]);
    const columns = db.pragma("table_info(project_key_items)");
    expect(columns).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "initial_text", notnull: 1 }),
      expect.objectContaining({ name: "last_operation", notnull: 1 }),
      expect.objectContaining({ name: "version", notnull: 1, dflt_value: "0" }),
      expect.objectContaining({ name: "deleted_at", notnull: 0 }),
    ]));
  });
});

it.each(["", "relative.sqlite"])("refuses a missing or relative database path: %j", filename => {
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_ABSOLUTE_PATH_REQUIRED");
});
it("rejects noncanonical paths without creating their target", () => {
  const filename = fixture();
  expect(() => initialize(path.dirname(filename) + "/../" + path.basename(path.dirname(filename)) + "/fixture.sqlite"))
    .toThrow("BOOTSTRAP_NONCANONICAL_PATH");
  expect(fs.existsSync(filename)).toBe(false);
});
it.each(["", "1234", "aaaaaaaaa"])("validates administrator credentials before reserving any files: %j", weak => {
  const filename = fixture();
  expect(() => initializeDatabase({ databasePath: filename, bundle: bundle(), adminUsername, adminPassword: weak }))
    .toThrow("BOOTSTRAP_ADMIN_PASSWORD_POLICY");
  expect(fs.readdirSync(path.dirname(filename))).toEqual([]);
});
it("rejects an invalid administrator name before reserving files", () => {
  const filename = fixture();
  expect(() => initializeDatabase({ databasePath: filename, bundle: bundle(), adminUsername: "bad/name", adminPassword: password }))
    .toThrow("BOOTSTRAP_ADMIN_NAME_REQUIRED");
  expect(fs.readdirSync(path.dirname(filename))).toEqual([]);
});

it("refuses an unknown existing business database before opening or writing SQLite sidecars", () => {
  const filename = fixture();
  const db = new Database(filename); db.exec("CREATE TABLE private_data(value TEXT); INSERT INTO private_data VALUES('synthetic')"); db.close();
  const before = hash(fs.readFileSync(filename));
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_UNKNOWN_EXISTING_DATABASE");
  expect(hash(fs.readFileSync(filename))).toBe(before);
  expect(fs.readdirSync(path.dirname(filename))).toEqual(["fixture.sqlite"]);
});
it("refuses links in parent directories and database targets", () => {
  const filename = fixture(), destination = fixture();
  fs.writeFileSync(destination, "synthetic");
  fs.symlinkSync(path.dirname(destination), path.join(path.dirname(filename), "redirect"), "dir");
  expect(() => initialize(path.join(path.dirname(filename), "redirect", "another.sqlite"))).toThrow("BOOTSTRAP_REDIRECTED_PARENT");
  fs.symlinkSync(destination, filename);
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_REDIRECTED_TARGET");
});
it("refuses a hardlinked database target", () => {
  const filename = fixture(), other = fixture(); fs.writeFileSync(other, "synthetic"); fs.linkSync(other, filename);
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_REDIRECTED_TARGET");
});
it("refuses a group-writable target directory", () => {
  const filename = fixture(); fs.chmodSync(path.dirname(filename), 0o770);
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_PARENT_NOT_PRIVATE");
  expect(fs.existsSync(filename)).toBe(false);
});
it("does not reuse an incomplete reservation", () => {
  const filename = fixture(); fs.writeFileSync(`${filename}.fde-bootstrap.json`, "{}", { mode: 0o600 });
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_INCOMPLETE_RESERVATION");
  expect(fs.existsSync(filename)).toBe(false);
});

it("rolls back schema and admin together, preserves failure evidence and refuses automatic retry", () => {
  const filename = fixture(), broken = bundle();
  // Synthetic registered SQL fault after the schema: transaction must preserve no partial business tables.
  broken.steps.push({ id: "fault-step", kind: "foundation", file: "fault.sql", sha256: hash("INVALID SQL"), sql: "INVALID SQL" });
  expect(() => initializeDatabase({ databasePath: filename, bundle: broken, adminUsername, adminPassword: password })).toThrow();
  expect(fs.existsSync(`${filename}.fde-bootstrap.json`)).toBe(true);
  expect(read(filename, db => db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all())).toEqual([]);
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_INCOMPLETE_DATABASE");
});
it("detects migration history tampering", () => {
  const filename = fixture(); initialize(filename);
  const db = new Database(filename); db.exec("UPDATE fde_bootstrap_steps SET sha256='modified'"); db.close();
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_HISTORY_MISMATCH");
});
it("rolls back all schema when the final administrator insert fails", () => {
  const filename = fixture(), broken = bundle();
  const sql = "CREATE TRIGGER synthetic_admin_fault BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT,'synthetic admin failure'); END";
  broken.steps.push({ id: "admin-fault", kind: "foundation", file: "fault.sql", sha256: hash(sql), sql });
  expect(() => initializeDatabase({ databasePath: filename, bundle: broken, adminUsername, adminPassword: password }))
    .toThrow("synthetic admin failure");
  expect(read(filename, db => db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all())).toEqual([]);
  expect(fs.existsSync(`${filename}.fde-bootstrap.json`)).toBe(true);
});
it("rejects exposed marker permissions and malformed marker contents", () => {
  const filename = fixture(); initialize(filename);
  const marker = `${filename}.fde-bootstrap.json`;
  fs.chmodSync(marker, 0o644);
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_MARKER_PERMISSIONS");
  fs.chmodSync(marker, 0o600); fs.writeFileSync(marker, "null");
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_MARKER_MISMATCH");
});
it("reports unrelated extra tables without treating every additive object as an application startup failure", () => {
  const filename = fixture(); initialize(filename);
  const db = new Database(filename); db.exec("CREATE TABLE unexpected(value TEXT)"); db.close();
  expect(verifyDatabase(filename, bundle()).extraObjects).toEqual(["unexpected"]);
  expect(read(filename, db => db.prepare("SELECT name FROM sqlite_master WHERE name='unexpected'").pluck().get())).toBe("unexpected");
});
it("detects a copied reservation from another initialized database", () => {
  const filename = fixture(), other = fixture(); initialize(filename); initialize(other);
  fs.copyFileSync(`${other}.fde-bootstrap.json`, `${filename}.fde-bootstrap.json`);
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_STATE_MISMATCH");
});
it("rejects invalid foreign keys even when the schema is unchanged", () => {
  const filename = fixture(); initialize(filename);
  const db = new Database(filename); db.pragma("foreign_keys=OFF");
  db.exec("INSERT INTO projects(code,customer_group_id,name,owner_user_id) VALUES('bad-fk',999999,'Synthetic orphan',999999)"); db.close();
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_FOREIGN_KEY_FAILED");
});

function copiedBundle() {
  const directory = path.dirname(fixture());
  copyBundleTo(directory);
  return directory;
}
it.each(["foundation.sql", "quote-estimate-jobs.sql", "project-architecture-images.sql", "project-tech-stack.sql", "requirement-stage.sql", "requirement-task-deletion.sql", "ai-runtime.sql", "customer-master-profiles.sql", "task-collaborators.sql", "quote-contract-runtime.sql", "risk-collaborators.sql", "project-risk-images.sql", "customer-visit-materials.sql", "risk-deletion.sql", "library-repositories.sql", "library-upload-stage.sql", "customer-material-organization.sql", "runtime-auxiliary.sql", "access-requests.sql", "knowledge-project-attachments.sql", "customer-knowledge-revisions.sql"])("verifies the shipped checksum of %s before reserving a database", name => {
  const directory = copiedBundle(); fs.appendFileSync(path.join(directory, name), "\n-- tampered");
  expect(() => readBootstrapBundle(directory)).toThrow("BOOTSTRAP_SQL_CHECKSUM_MISMATCH");
});

const initialBootstrapSchema = {
  source: "4186721f27fd0f02387857dc857c9f34f61df9ec",
  schemaSha256: "b0136d8fda8fa48864a70dd1cdd8e2f0614566acb7a29ef967dfd5985b625855",
};
it.each([
  { baselineId: "fde-core-20261201-v1", steps: 2, ...initialBootstrapSchema,
    sha256: "5e13d1481169a95b4aef064a421abdb83c5c862c2c05ed0fecf8df7f6d0ca1f7" },
  { baselineId: "fde-core-20261202-v2", steps: 3, ...initialBootstrapSchema,
    sha256: "7ceec426c3ea7e086ee5a5ae84a8d640cfb45c2802616caaf4d0095cb331a7b2" },
  { baselineId: "fde-core-20261202-v3", steps: 4, source: "83e67b00eb3f6161b62a7b44f27cbda2ccd0e82b",
    schemaSha256: "b50ccbf867a8ac0cf49c1d9d07ad8f4a6b11a55cd74fde46a87c6787800acb5c",
    sha256: "46b59db5443b8c4f8bc25d55aec39c9b3c3cc51e48fcfdf229f437ff918bbe87" },
  { baselineId: "fde-core-20261203-v4", steps: 5, source: "83e67b00eb3f6161b62a7b44f27cbda2ccd0e82b",
    schemaSha256: "240e3291e17410df555f25193320944907454f3b0b9488e48b0f80a5558a66de",
    sha256: "1886fc83ea3e39acddcba85cbea11f2ddb6a64be0d4df25aab180632caccd560" },
  { baselineId: "fde-core-20261204-v5", steps: 6, source: "cd3a8d000d44971cf6b9b768ca02a9254bad2deb",
    schemaSha256: "f87d2620f0533656f0d192d39bf760dcd5a68deadf61216e2e1890dafa0179f4",
    sha256: "d21be959c7a68e1cdcf4192d6881e32b05cf3cec6b665af9fd5c03ef146bc46f" },
  { baselineId: "fde-core-20261207-v6", steps: 7, source: "eb7e4f7ba6c7181b4c57436d49c421950c83c7f8",
    schemaSha256: "6792c18d294562c0563c81e8909f6a10aa1053eb952053bcb5d91db4e30a199f", sha256: "476f59a967c640a6b8c3fd75faf9b8fdfebe183064813e0e6276f532b0965b9b" },
  { baselineId: "fde-core-20261207-ai-v2", steps: 8, source: "eb7e4f7ba6c7181b4c57436d49c421950c83c7f8",
    schemaSha256: "6792c18d294562c0563c81e8909f6a10aa1053eb952053bcb5d91db4e30a199f", sha256: "be91f78374638df5893dc69742dde89749b0b48a71d9de51ca94d80b9507760e" },
  { baselineId: "fde-core-20261208-ai-v3-customer-master", steps: 9, source: "ae81ccbaf7d5ceaa80ba6c1bbe057843c90ba331",
    schemaSha256: "307974e2edcf146424d382203381e96e2a403409f209f98d12d86326540d1125", sha256: "5a803dca27b4305233c2036f605860a43e5c11a6e1db24cccae1cd86d0389d55" },
])("preserves $baselineId on incompatible bootstrap and upgrades its stage by explicit migration", historical => {
  const directory = copiedBundle();
  const manifest = bundle().manifest;
  delete manifest.upgradeOrigins;
  manifest.baselineId = historical.baselineId;
  manifest.initialSource = historical.source;
  manifest.schemaSha256 = historical.schemaSha256;
  manifest.steps = manifest.steps.slice(0, historical.steps);
  fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const original = readBootstrapBundle(directory);
  expect(original.manifestSha256).toBe(historical.sha256);
  const filename = fixture();
  initializeDatabase({ databasePath: filename, bundle: original, adminUsername, adminPassword: password });
  const fixtureDir = path.dirname(filename);
  const files = () => fs.readdirSync(fixtureDir).sort().map(name => [name, hash(fs.readFileSync(path.join(fixtureDir, name)))]);
  const before = files();
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_MARKER_MISMATCH");
  expect(files()).toEqual(before);
  expect(() => initialize(filename)).toThrow("BOOTSTRAP_MARKER_MISMATCH");
  expect(files()).toEqual(before);
  expect(verifyDatabase(filename, original).status).toBe("verified");
  migrateRequirementStage(filename);
  expect(read(filename, db => db.pragma("table_info(requirements)"))).toContainEqual(
    expect.objectContaining({ name: "stage", notnull: 1, dflt_value: "'产品定位'" })
  );
  expect(read(filename, db => db.prepare("SELECT baseline_id FROM fde_bootstrap_state WHERE id=1").pluck().get()))
    .toBe(historical.baselineId);
});
it("initializes a fresh AI-ready database with customer profiles, deletion markers, quote jobs, architecture images and tech stacks", () => {
  const filename = fixture();
  expect(initialize(filename).baselineId).toBe("fde-core-20261223-customer-knowledge-revisions-v1");
  migrateRequirementStage(filename);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  expect(read(filename, db => db.pragma("table_info(requirements)"))).toContainEqual(
    expect.objectContaining({ name: "stage", notnull: 1, dflt_value: "'产品定位'" })
  );
  read(filename, db => {
    for (const table of ["requirements", "project_plan_items"]) {
      expect(db.pragma(`table_info(${table})`)).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "deleted_at", notnull: 0 }),
        expect.objectContaining({ name: "deleted_by", notnull: 0 }),
      ]));
      expect(db.pragma(`foreign_key_list(${table})`)).toContainEqual(
        expect.objectContaining({ from: "deleted_by", table: "users", to: "id" })
      );
    }
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
      AND (name GLOB 'project_architecture_*' OR name GLOB 'project_tech_stack*' OR name IN ('quote_estimate_jobs', 'customer_visit_analysis_history', 'customer_master_profiles', 'project_task_collaborators', 'project_risk_collaborators', 'project_risk_images', 'project_risk_image_files', 'customer_visit_materials')) ORDER BY name`).pluck().all();
    expect(tables).toEqual(["customer_master_profiles", "customer_visit_analysis_history", "customer_visit_materials", "project_architecture_collections", "project_architecture_drafts",
      "project_architecture_files", "project_architecture_revisions",
      "project_risk_collaborators", "project_risk_image_files", "project_risk_images",
      "project_task_collaborators", "project_tech_stack_operations", "project_tech_stacks", "quote_estimate_jobs"]);
    const uniqueIndexes = db.prepare(`SELECT idx.name FROM sqlite_master tbl, pragma_index_list(tbl.name) idx
      WHERE tbl.type='table' AND tbl.name GLOB 'project_architecture_*' AND idx."unique"=1 AND idx.origin='c'
      ORDER BY idx.name`).pluck().all();
    expect(uniqueIndexes).toEqual(["idx_project_architecture_draft", "idx_project_architecture_file_key",
      "idx_project_architecture_operation", "idx_project_architecture_revision"]);
  });
});
it.each([null, {}, { formatVersion: 1, baselineId: "good-id" }])("refuses malformed manifests: %j", value => {
  const directory = copiedBundle(); fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(value));
  expect(() => readBootstrapBundle(directory)).toThrow("BOOTSTRAP_INVALID_MANIFEST");
});
it("refuses redirected migration files and path traversal in the manifest", () => {
  const directory = copiedBundle(), parsed = bundle().manifest;
  parsed.steps[0].file = "../baseline.sql";
  fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(parsed));
  expect(() => readBootstrapBundle(directory)).toThrow("BOOTSTRAP_INVALID_STEP");
});
it("rejects duplicate migration identifiers", () => {
  const directory = copiedBundle(), parsed = bundle().manifest;
  parsed.steps.push(parsed.steps[0]); fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(parsed));
  expect(() => readBootstrapBundle(directory)).toThrow("BOOTSTRAP_INVALID_STEP");
});
it("runs the packaged CLI, refuses implicit paths, and never logs administrator credentials", () => {
  const filename = fixture();
  const missing = cli(""); expect(missing.status).toBe(1); expect(missing.stderr).toContain("BOOTSTRAP_ABSOLUTE_PATH_REQUIRED");
  const result = cli(filename); expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe("initialized");
  const repeated = cli(filename); expect(repeated.status, repeated.stderr).toBe(0);
  const verified = cli(filename, "verify"); expect(verified.status, verified.stderr).toBe(0);
  const invalid = cli(filename, "push"); expect(invalid.status).toBe(1);
  const logs = [missing, result, repeated, verified, invalid].map(r => r.stdout + r.stderr).join("\n");
  expect(logs).not.toContain(password);
  const passwordHash = read(filename, db => db.prepare("SELECT password_hash FROM users").pluck().get()) as string;
  expect(logs).not.toContain(passwordHash);
});
it("serializes simultaneous first initializers without resetting the successful administrator", async () => {
  // Separate OS processes start against the same private path. No shared connection or mocked lock.
  const { spawn } = await import("node:child_process");
  const filename = fixture();
  const start = () => new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(tools, "cli.mjs"), "init"], {
      env: { ...process.env, DATABASE_PATH: filename, FDE_BOOTSTRAP_ADMIN_NAME: adminUsername,
        FDE_BOOTSTRAP_ADMIN_PASSWORD: password }, stdio: "ignore", timeout: 30_000,
    }); child.on("error", reject); child.on("exit", resolve);
  });
  const statuses = await Promise.all([start(), start()]);
  expect(statuses).toContain(0);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  expect(read(filename, db => db.prepare("SELECT COUNT(*) FROM users").pluck().get())).toBe(1);
}, 40_000);

function actor(filename: string, phase: "write" | "readback" | "quote-status") {
  const result = spawnSync(process.execPath, [path.join(tools, "actor.mjs")], {
    env: { ...process.env, FDE_BOOTSTRAP_FIXTURE_PATH: filename, FDE_BOOTSTRAP_FIXTURE_PASSWORD: password,
      FDE_BOOTSTRAP_FIXTURE_PHASE: phase },
    encoding: "utf8", timeout: 30_000, maxBuffer: 512_000,
  });
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  const line = result.stdout.split("\n").find(value => value.startsWith("FDE_BOOTSTRAP_HTTP "));
  expect(line).toBeDefined();
  expect(result.stdout + result.stderr).not.toContain(password);
  return JSON.parse(line!.slice("FDE_BOOTSTRAP_HTTP ".length)) as unknown;
}

function quoteJobsSchema(db: Database.Database) {
  const indexes = db.prepare(`SELECT name, "unique", origin, partial FROM pragma_index_list('quote_estimate_jobs')
    ORDER BY name`).all() as Array<{ name: string; unique: number; origin: string; partial: number }>;
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").pluck();
  const indexColumns = db.prepare("SELECT seqno, name, desc, coll, key FROM pragma_index_xinfo(?) ORDER BY seqno");
  return {
    columns: db.pragma("table_xinfo(quote_estimate_jobs)"),
    indexes: indexes.map(index => {
      const sql = definition.get(index.name) as string | null;
      const predicate = sql?.match(/\bWHERE\s+([\s\S]+)$/i)?.[1].trim() ?? null;
      return { ...index, columns: indexColumns.all(index.name), predicate };
    }),
  };
}

it("ships the schema created by the quote service and keeps the bootstrap fingerprint after its first status read", () => {
  const legacy = fixture();
  new Database(legacy).close();
  expect(actor(legacy, "quote-status")).toEqual([]);
  const runtime = read(legacy, quoteJobsSchema);
  expect(runtime.indexes.filter(index => index.origin === "c").map(index => index.name)).toEqual([
    "idx_quote_estimate_jobs_active", "idx_quote_jobs_lane_queue", "idx_quote_jobs_retention", "idx_quote_jobs_scope",
  ]);

  const filename = fixture();
  initialize(filename);
  expect(read(filename, quoteJobsSchema)).toEqual(runtime);
  const before = read(filename, structureFingerprint);
  expect(actor(filename, "quote-status")).toEqual([]);
  expect(read(filename, structureFingerprint)).toBe(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
}, 30_000);

it("uses actual HTTP auth/project/key-item CRUD on a new database and preserves them across repeated init/verify", () => {
  const filename = fixture(); initialize(filename);
  expect(actor(filename, "write")).toEqual({ login: true, forcedPasswordChange: true,
    revokedOldSession: true, customerCreated: true, projectCreated: true, acceptance: true, blockedFlag: true, overview: true,
    keyItems: { empty: true, created: true, updated: true, deleted: true, retained: true } });
  const snapshot = () => read(filename, db => {
    const user = db.prepare("SELECT password_hash,must_change_password,token_version FROM users").get() as
      { password_hash: string; must_change_password: number; token_version: number };
    return { passwordDigest: hash(user.password_hash), mustChangePassword: user.must_change_password,
      tokenVersion: user.token_version, items: db.prepare("SELECT * FROM project_key_items ORDER BY id").all() as { deleted_at: number | null }[] };
  });
  const before = snapshot();
  expect(before.mustChangePassword).toBe(0);
  expect(before.tokenVersion).toBe(1);
  expect(before.items).toHaveLength(2);
  expect(before.items.filter(row => row.deleted_at === null)).toHaveLength(1);
  for (const command of ["init", "verify", "init", "verify"]) {
    const repeated = cli(filename, command);
    expect(repeated.status, repeated.stderr).toBe(0);
    expect(JSON.parse(repeated.stdout).status).toBe("verified");
    expect(snapshot()).toEqual(before);
  }
  expect(actor(filename, "readback")).toEqual({ phase: "readback", passwordPreserved: true,
    projectPreserved: true, keyItemsPreserved: true });
  expect(snapshot()).toEqual(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
}, 40_000);

it("initializes the task collaboration indexes and foreign keys before first use without later structure drift", () => {
  const filename = fixture(); initialize(filename);
  const before = read(filename, structureFingerprint);
  const db = new Database(filename);
  try {
    expect(db.pragma("index_list(project_task_collaborators)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idx_project_task_collaborator_unique", unique: 1 }),
      expect.objectContaining({ name: "idx_project_task_collaborator_project", unique: 0 }),
    ]));
    expect(db.pragma("foreign_key_list(project_task_collaborators)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: "project_id", table: "projects", to: "id" }),
      expect.objectContaining({ from: "task_id", table: "project_plan_items", to: "id" }),
      expect.objectContaining({ from: "user_id", table: "users", to: "id" }),
      expect.objectContaining({ from: "created_by", table: "users", to: "id" }),
    ]));
    db.exec(fs.readFileSync(path.join(source, "task-collaborators.sql"), "utf8"));
    db.exec(fs.readFileSync(path.join(source, "task-collaborators.sql"), "utf8"));
  } finally { db.close(); }
  expect(read(filename, structureFingerprint)).toBe(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
});
