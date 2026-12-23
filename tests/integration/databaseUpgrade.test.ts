import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fork, spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";
import * as relations from "@db/relations";
import * as schema from "@db/schema";
import { reserveProjectId } from "@db/repositories/knowledge-pack/projectMaterials";
import { initializeDatabase, readBootstrapBundle, structureFingerprint, upgradeDatabase, verifyDatabase } from "../../db/bootstrap/initialize";
import { migrateQuoteWrites } from "../../db/quote-write-schema";
import { migrateQuoteContractSchema, migrateSignedContractSnapshots, migrateFinalizedContractSnapshots } from "../../api/services/quoteContractSchema";
import { migrateQuoteContractAiReviews } from "../../api/services/quoteContractReviewSchema";

const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const bundle = () => readBootstrapBundle(path.resolve("db/bootstrap"));
const actor = path.join(process.env.FDE_TEST_ROOT!, "database-upgrade", "actor.mjs");
beforeAll(async () => {
  await build({ entryPoints: { actor: "tests/support/databaseUpgradeActor.ts", "legacy-access": "db/migrate-access-requests.ts" },
    outdir: path.dirname(actor), outExtension: { ".js": ".mjs" },
    platform: "node", format: "esm", packages: "external", bundle: true, logLevel: "silent",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' } });
});
const fixture = () => {
  const dir = path.join(process.env.FDE_TEST_ROOT!, "database-upgrade", randomUUID());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, "fixture.sqlite");
};
function legacy(filename: string) {
  const current = bundle(), origin = current.manifest.upgradeOrigins![0];
  const historical = { ...current, manifestSha256: origin.manifestSha256,
    manifest: { ...current.manifest, baselineId: origin.baselineId, upgradeOrigins: undefined,
      steps: current.manifest.steps.slice(0, origin.stepCount) }, steps: current.steps.slice(0, origin.stepCount) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  return historical;
}
function open<T>(filename: string, fn: (db: Database.Database) => T): T {
  const db = new Database(filename, { fileMustExist: true });
  try { return fn(db); } finally { db.close(); }
}
function oldRuntime(db: Database.Database, all: boolean) {
  // A legacy application had no managed gate. Reproduce its DDL using the same
  // versioned SQL, selecting statements to model partial vs complete first use.
  const sql = bundle().steps.find(step => step.file === "quote-contract-runtime.sql")!.sql;
  if (all) db.exec(sql);
  else db.exec(sql.slice(0, sql.indexOf("CREATE TABLE IF NOT EXISTS quote_write_requests")));
}

it.each(["unused", "partial", "complete"])("upgrades a known %s origin without resetting identity, data or sidecar", state => {
  const filename = fixture(); legacy(filename);
  open(filename, db => {
    db.exec("INSERT INTO customer_groups(name,normalized_name) VALUES('Upgrade fixture','upgrade fixture')");
    if (state !== "unused") oldRuntime(db, state === "complete");
  });
  const marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  const before = open(filename, db => db.prepare("SELECT * FROM users").all());
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(upgradeDatabase(filename, bundle()).status).toBe("upgraded");
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
  expect(open(filename, db => db.prepare("SELECT * FROM users").all())).toEqual(before);
  expect(open(filename, db => db.prepare("SELECT name FROM customer_groups").pluck().all())).toEqual(["Upgrade fixture"]);
  const fingerprint = open(filename, structureFingerprint);
  expect(upgradeDatabase(filename, bundle()).status).toBe("verified");
  expect(open(filename, structureFingerprint)).toBe(fingerprint);
});

it("upgrades the eleven-step quote baseline to risk tables without replacing its history or data", () => {
  const filename = fixture(), current = bundle();
  const origin = current.manifest.upgradeOrigins!.find(item => item.baselineId === "fde-core-20261209-quote-contract-v1")!;
  expect(origin.stepCount).toBe(11);
  const historical = { ...current, manifestSha256: origin.manifestSha256,
    manifest: { ...current.manifest, baselineId: origin.baselineId, upgradeOrigins: undefined,
      steps: current.manifest.steps.slice(0, origin.stepCount) }, steps: current.steps.slice(0, origin.stepCount) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  open(filename, db => db.exec("INSERT INTO customer_groups(name,normalized_name) VALUES('Preserve quote baseline','preserve quote baseline')"));
  const marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  const history = open(filename, db => db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all());
  const users = open(filename, db => db.prepare("SELECT * FROM users").all());
  expect(() => verifyDatabase(filename, current)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(upgradeDatabase(filename, current).status).toBe("upgraded");
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
  expect(open(filename, db => db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all()).slice(0, 11)).toEqual(history);
  expect(open(filename, db => db.prepare("SELECT * FROM users").all())).toEqual(users);
  expect(open(filename, db => db.prepare("SELECT name FROM customer_groups").pluck().all())).toEqual(["Preserve quote baseline"]);
  expect(open(filename, db => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('project_risk_collaborators','project_risk_images','project_risk_image_files') ORDER BY name").pluck().all()))
    .toEqual(["project_risk_collaborators", "project_risk_image_files", "project_risk_images"]);
});

it("rolls back a failed access-request upgrade, then preserves the exact nineteen-step database and pending requests on retry", () => {
  const filename = fixture(), current = bundle();
  // Reconstruct the manifest at 4a135449, including its original list of accepted sources.
  const manifest = { ...current.manifest, baselineId: "fde-core-20261211-runtime-auxiliary-v1",
    steps: current.manifest.steps.slice(0, 19), upgradeOrigins: current.manifest.upgradeOrigins!.filter(item => item.stepCount < 19) };
  const manifestSha256 = hash(JSON.stringify(manifest, null, 2) + "\n");
  expect(manifestSha256).toBe("722c3c8bca450b5459004873186a4157f8415c69a0875a840e8aaedf2790b169");
  expect(current.manifest.upgradeOrigins).toContainEqual({ baselineId: manifest.baselineId, manifestSha256, stepCount: 19 });
  expect(current.steps[19]).toMatchObject({ id: "20261207-access-requests-v1", file: "access-requests.sql" });
  const historical = { manifest, manifestSha256, steps: current.steps.slice(0, 19) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  open(filename, db => db.exec("INSERT INTO customer_groups(id,name,normalized_name) VALUES(770,'Access fixture','access fixture')"));
  const snapshot = () => open(filename, db => ({
    users: db.prepare("SELECT * FROM users").all(),
    customers: db.prepare("SELECT * FROM customer_groups").all(),
    receipts: db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all(),
  }));
  const before = snapshot(), marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  const fingerprint = open(filename, structureFingerprint);
  expect(() => verifyDatabase(filename, current)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");

  const legacyAttempt = spawnSync(process.execPath, [path.join(path.dirname(actor), "legacy-access.mjs")], {
    env: { ...process.env, DATABASE_PATH: filename }, encoding: "utf8", timeout: 30_000,
  });
  expect(legacyAttempt.status).toBe(1);
  expect(legacyAttempt.stderr).toContain("Managed database: use bootstrap upgrade");
  expect(open(filename, structureFingerprint)).toBe(fingerprint);
  expect(snapshot()).toEqual(before);

  // Only the real fixture has this customer. Fail after the table and unique index have been created.
  const request = `INSERT INTO access_requests(object_type,object_id,applicant_id,reason)
    SELECT 'customer',id,1,'Synthetic access' FROM customer_groups WHERE id=770;`;
  const broken = structuredClone(current);
  broken.steps[19].sql += `\n${request}\n${request}`;
  expect(() => upgradeDatabase(filename, broken)).toThrow("UNIQUE constraint failed: access_requests");
  expect(open(filename, structureFingerprint)).toBe(fingerprint);
  expect(snapshot()).toEqual(before);
  expect(verifyDatabase(filename, historical).status).toBe("verified");

  expect(upgradeDatabase(filename, current).status).toBe("upgraded");
  const after = snapshot();
  expect({ ...after, receipts: after.receipts.slice(0, 19) }).toEqual(before);
  expect(after.receipts[19]).toMatchObject({ sequence: 19, id: current.steps[19].id, sha256: current.steps[19].sha256 });
  open(filename, db => db.exec(request));
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  expect(snapshot()).toEqual(after);
  expect(open(filename, db => db.prepare("SELECT object_type,object_id,applicant_id,status FROM access_requests").all()))
    .toEqual([{ object_type: "customer", object_id: 770, applicant_id: 1, status: "pending" }]);
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
});

it("rolls back a failed project attachment upgrade and preserves the twenty-step project, originals and pending requests on retry", () => {
  const filename = fixture(), current = bundle();
  // Reconstruct the exact access-request baseline shipped at 3d9d92bf.
  const manifest = { ...current.manifest, baselineId: "fde-core-20261215-access-requests-v1",
    steps: current.manifest.steps.slice(0, 20), upgradeOrigins: current.manifest.upgradeOrigins!.filter(item => item.stepCount < 20) };
  const manifestSha256 = hash(JSON.stringify(manifest, null, 2) + "\n");
  expect(manifestSha256).toBe("08fe821c17a63b34eb3fdae656541ed72de92e2f67a5c73f6cbcf3c595c5afed");
  expect(current.manifest.upgradeOrigins).toContainEqual({ baselineId: manifest.baselineId, manifestSha256, stepCount: 20 });
  expect(current.steps[20]).toMatchObject({ id: "20261222-knowledge-project-attachments-v1", file: "knowledge-project-attachments.sql" });
  const historical = { manifest, manifestSha256, steps: current.steps.slice(0, 20) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  open(filename, db => db.exec(`
    INSERT INTO customer_groups(id,name,normalized_name) VALUES(771,'Project fixture','project fixture');
    INSERT INTO projects(id,code,name,customer_group_id,owner_user_id) VALUES(772,'OLD','Existing project',771,1);
    INSERT INTO source_documents(id,project_id,customer_group_id,source_type,title,storage_key,file_sha256,created_by,occurred_at)
      VALUES(773,772,771,'manual','Original document','synthetic/old.txt','${hash("original")}',1,1000);
    INSERT INTO access_requests(object_type,object_id,applicant_id,reason) VALUES('project',772,1,'Synthetic access');
  `));
  const snapshot = () => open(filename, db => ({
    projects: db.prepare("SELECT * FROM projects").all(),
    sequence: db.prepare("SELECT seq FROM sqlite_sequence WHERE name='projects'").pluck().get(),
    documents: db.prepare("SELECT * FROM source_documents").all(),
    requests: db.prepare("SELECT * FROM access_requests").all(),
    receipts: db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all(),
  }));
  const before = snapshot(), marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  const fingerprint = open(filename, structureFingerprint);
  expect(() => verifyDatabase(filename, current)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");

  // The empty schema reference has no original. Only the real migration hits the duplicate link.
  const link = `INSERT INTO knowledge_project_sources(project_id,source_id,source_version,digest,source_document_id,actor_id)
    SELECT project_id,'original',1,file_sha256,id,created_by FROM source_documents WHERE id=773;`;
  const broken = structuredClone(current);
  broken.steps[20].sql += `\n${link}\n${link}`;
  expect(() => upgradeDatabase(filename, broken)).toThrow("UNIQUE constraint failed: knowledge_project_sources");
  expect(open(filename, structureFingerprint)).toBe(fingerprint);
  expect(snapshot()).toEqual(before);
  expect(verifyDatabase(filename, historical).status).toBe("verified");

  expect(upgradeDatabase(filename, current).status).toBe("upgraded");
  const after = snapshot();
  expect({ ...after, receipts: after.receipts.slice(0, 20) }).toEqual(before);
  expect(after.receipts[20]).toMatchObject({ sequence: 20, id: current.steps[20].id, sha256: current.steps[20].sha256 });
  open(filename, db => {
    expect(db.prepare("SELECT COUNT(*) FROM knowledge_project_reservations").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM knowledge_project_sources").pluck().get()).toBe(0);
    db.exec(link);
  });
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  expect(snapshot()).toEqual(after);
  expect(open(filename, db => db.prepare("SELECT project_id,source_document_id FROM knowledge_project_sources").all()))
    .toEqual([{ project_id: 772, source_document_id: 773 }]);
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
});

it("upgrades the exact 21-step database without adopting old material or losing prior records on failure or retry", () => {
  const filename = fixture(), current = bundle();
  const manifest = { ...current.manifest, baselineId: "fde-core-20261222-knowledge-project-attachments-v1",
    steps: current.manifest.steps.slice(0, 21), upgradeOrigins: current.manifest.upgradeOrigins!.filter(item => item.stepCount < 21) };
  const manifestSha256 = hash(JSON.stringify(manifest, null, 2) + "\n");
  expect(manifestSha256).toBe("aaac8f203cafaa454ddf057e50fd3e4280c14bb0a5fab1b0403dfd881e60339f");
  expect(current.manifest.upgradeOrigins).toContainEqual({ baselineId: manifest.baselineId, manifestSha256, stepCount: 21 });
  expect(current.steps[21]).toMatchObject({ id: "20261223-customer-knowledge-revisions-v1", file: "customer-knowledge-revisions.sql" });
  const historical = { manifest, manifestSha256, steps: current.steps.slice(0, 21) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  open(filename, db => db.exec(`
    INSERT INTO customer_groups(id,name,normalized_name) VALUES(71,'Synthetic group','synthetic group');
    INSERT INTO customer_master_profiles(customer_group_id,industry,initial_follower_user_id) VALUES(71,'Test',1);
    INSERT INTO customers(id,slug,name,data,user_id,customer_group_id,visit_number)
      VALUES(72,'visit-72','Synthetic visit','{"overview":"Unconfirmed AI draft"}',1,71,1);
    INSERT INTO customer_visit_materials(visit_id,version,content,request_hash) VALUES(72,1,'Original','a'),(72,2,'Supplement','b');
    INSERT INTO customer_visit_material_batches(id,visit_id,submission_id,request_hash,created_by)
      VALUES(73,72,'batch-1','a',1),(74,72,'batch-2','b',1);
    INSERT INTO customer_visit_material_versions(visit_id,material_version,batch_id) VALUES(72,1,73),(72,2,74);
    INSERT INTO action_items(customer_group_id,source_visit_id,fingerprint,content,owner)
      VALUES(71,72,'commitment-72','Prior commitment','Synthetic owner');
    INSERT INTO access_requests(object_type,object_id,applicant_id,reason) VALUES('customer',71,1,'Synthetic request');
    INSERT INTO users(id,username,password_hash,status) VALUES(2,'reviewer','synthetic','approved');
  `));
  const key = { actorId: 2, reviewId: "pending", requestId: "request-75", requestHash: hash("pending") };
  const reserve = (db: Database.Database) =>
    reserveProjectId(drizzle(db, { schema: { ...schema, ...relations } }), key, () => true);
  const reservedId = open(filename, reserve);
  const checkReservation = () => open(filename, db => {
    const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='projects'").pluck();
    expect(sequence.all()).toEqual([reservedId]);
    expect(reserve(db)).toBe(reservedId);
    expect(sequence.all()).toEqual([reservedId]);
    // Undo the probe so an ordinary insert cannot repair a damaged sequence before the next check.
    db.exec("BEGIN");
    try {
      const ordinary = db.prepare("INSERT INTO projects(code,name,customer_group_id,owner_user_id) VALUES('PROBE','Ordinary',71,2)")
        .run().lastInsertRowid;
      expect(Number(ordinary)).toBeGreaterThan(reservedId);
    } finally {
      db.exec("ROLLBACK");
    }
  });
  checkReservation();
  const snapshot = () => open(filename, db => [
    "customer_groups", "customer_master_profiles", "customers", "customer_visit_materials", "customer_visit_material_batches",
    "customer_visit_material_versions", "action_items", "access_requests", "knowledge_project_reservations",
  ].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()));
  const history = () => open(filename, db => db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all());
  const before = snapshot(), prior = history(), marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  expect(() => verifyDatabase(filename, current)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");

  // Only the populated legacy copy hits the duplicate candidate, after the new table and index exist.
  const accept = `INSERT INTO customer_knowledge_revisions
    (customer_group_id,field_key,item_id,revision,operation,value,sources,actor_id,confirmed_at,review_id,candidate_key)
    SELECT customer_group_id,'overview','main',1,'create','Confirmed','[{"visitId":72,"batchId":74,"version":2}]',
      user_id,1800000000000,'review-1','candidate-1' FROM customers WHERE id=72;`;
  const broken = structuredClone(current);
  broken.steps[21].sql += `\n${accept}\n${accept.replace("'overview'", "'profile'")}`;
  expect(() => upgradeDatabase(filename, broken)).toThrow("UNIQUE constraint failed: customer_knowledge_revisions.review_id");
  expect(open(filename, db => db.prepare("SELECT name FROM sqlite_master WHERE tbl_name='customer_knowledge_revisions'").all())).toEqual([]);
  expect(history()).toEqual(prior);
  expect(snapshot()).toEqual(before);
  expect(verifyDatabase(filename, historical).status).toBe("verified");
  checkReservation();

  expect(upgradeDatabase(filename, current).status).toBe("upgraded");
  checkReservation();
  const after = history();
  expect(after.slice(0, 21)).toEqual(prior);
  expect(after[21]).toMatchObject({ sequence: 21, id: current.steps[21].id, sha256: current.steps[21].sha256 });
  open(filename, db => {
    expect(db.prepare("SELECT COUNT(*) FROM customer_knowledge_revisions").pluck().get()).toBe(0);
    db.exec(accept);
  });
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  expect(verifyDatabase(filename, current).status).toBe("verified");
  checkReservation();
  expect(open(filename, db => db.prepare("SELECT value,sources FROM customer_knowledge_revisions").all()))
    .toEqual([{ value: "Confirmed", sources: '[{"visitId":72,"batchId":74,"version":2}]' }]);
  expect(history()).toEqual(after);
  expect(snapshot()).toEqual(before);
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
});

it("refuses mismatched known tables and unexplained objects before any migration write", () => {
  for (const sql of ["CREATE TABLE quote_contracts(id INTEGER PRIMARY KEY, wrong TEXT)", "CREATE TABLE unexplained(value TEXT)"]) {
    const filename = fixture(); legacy(filename); open(filename, db => db.exec(sql));
    const before = open(filename, structureFingerprint);
    expect(() => upgradeDatabase(filename, bundle())).toThrow("BOOTSTRAP_STRUCTURE_MISMATCH");
    expect(open(filename, structureFingerprint)).toBe(before);
    expect(open(filename, db => db.prepare("SELECT COUNT(*) FROM fde_bootstrap_steps").pluck().get())).toBe(10);
  }
});

it("refuses a business migration receipt whose required tables are missing", () => {
  const filename = fixture(); legacy(filename);
  open(filename, db => db.exec("INSERT INTO schema_migrations(id) VALUES('20261116_quote_contract_v1')"));
  expect(() => upgradeDatabase(filename, bundle())).toThrow("BOOTSTRAP_BUSINESS_HISTORY_MISMATCH");
});

it("reports a non-unique additive index but rejects an unregistered unique constraint", () => {
  const filename = fixture(); legacy(filename); upgradeDatabase(filename, bundle());
  open(filename, db => db.exec("CREATE INDEX synthetic_extra_lookup ON customer_groups(name)"));
  expect(verifyDatabase(filename, bundle()).extraObjects).toEqual(["synthetic_extra_lookup"]);
  open(filename, db => db.exec("CREATE UNIQUE INDEX synthetic_extra_constraint ON customer_groups(name)"));
  expect(() => verifyDatabase(filename, bundle())).toThrow("BOOTSTRAP_STRUCTURE_MISMATCH");
});

it("does not silently initialize or adopt an unmarked database", () => {
  const filename = fixture(); openFresh();
  function openFresh() { const db = new Database(filename); db.exec("CREATE TABLE private_data(value TEXT)"); db.close(); }
  const before = hash(fs.readFileSync(filename));
  expect(() => upgradeDatabase(filename, bundle())).toThrow("BOOTSTRAP_UNKNOWN_EXISTING_DATABASE");
  expect(hash(fs.readFileSync(filename))).toBe(before);
});

it("requires upgrade before managed business entry points and never lazily modifies an incomplete managed database", () => {
  const filename = fixture(); legacy(filename);
  const before = open(filename, structureFingerprint);
  expect(() => open(filename, migrateQuoteWrites)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(() => open(filename, migrateQuoteContractSchema)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(open(filename, structureFingerprint)).toBe(before);
});

it("keeps schema and business receipts unchanged across all managed quote/contract initialization entry points", () => {
  const filename = fixture(); legacy(filename); upgradeDatabase(filename, bundle());
  const before = open(filename, db => ({ schema: structureFingerprint(db),
    migrations: db.prepare("SELECT * FROM schema_migrations ORDER BY id").all() }));
  open(filename, db => {
    for (let pass = 0; pass < 2; pass++) {
      migrateQuoteWrites(db); migrateQuoteContractSchema(db); migrateSignedContractSnapshots(db);
      migrateFinalizedContractSnapshots(db); migrateQuoteContractAiReviews(db);
    }
  });
  expect(open(filename, db => ({ schema: structureFingerprint(db),
    migrations: db.prepare("SELECT * FROM schema_migrations ORDER BY id").all() }))).toEqual(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
});

it("rolls back a process killed after real upgrade DDL, then safely upgrades on the next attempt", async () => {
  const filename = fixture(); legacy(filename);
  const before = open(filename, structureFingerprint);
  const child = fork(actor, [], { env: { ...process.env, FDE_UPGRADE_FIXTURE: filename, FDE_UPGRADE_PHASE: "interrupt" },
    stdio: ["ignore", "ignore", "ignore", "ipc"] });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Upgrade did not reach transaction checkpoint")), 15_000);
      child.once("message", message => {
        clearTimeout(timeout);
        if (message === "ddl-before-commit") resolve(); else reject(Error("Wrong checkpoint"));
      });
      child.once("error", reject);
      child.once("exit", () => { clearTimeout(timeout); reject(Error("Upgrade exited before checkpoint")); });
    });
    const exit = new Promise(resolve => child.once("exit", resolve));
    child.kill("SIGKILL"); await exit;
    expect(open(filename, structureFingerprint)).toBe(before);
    expect(open(filename, db => db.prepare("SELECT COUNT(*) FROM fde_bootstrap_steps").pluck().get())).toBe(10);
    expect(upgradeDatabase(filename, bundle()).status).toBe("upgraded");
    expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
}, 25_000);

it("serializes real competing upgrade processes without duplicate receipts", async () => {
  const filename = fixture(); legacy(filename);
  const start = () => new Promise<number | null>((resolve, reject) => {
    const child = fork(actor, [], { env: { ...process.env, FDE_UPGRADE_FIXTURE: filename }, stdio: "ignore", timeout: 20_000 });
    child.once("error", reject); child.once("exit", code => resolve(code));
  });
  expect(await Promise.all([start(), start()])).toContain(0);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  expect(open(filename, db => db.prepare("SELECT COUNT(*) FROM fde_bootstrap_steps").pluck().get())).toBe(bundle().steps.length);
}, 30_000);

it("uses real authenticated quote approval, contract finalization/signing and review persistence, then restarts and reads back", async () => {
  const filename = fixture(); legacy(filename); upgradeDatabase(filename, bundle());
  const before = open(filename, structureFingerprint);
  const run = (phase: string) => new Promise<void>((resolve, reject) => {
    const child = fork(actor, [], { env: { ...process.env, FDE_UPGRADE_FIXTURE: filename, FDE_UPGRADE_PHASE: phase },
      stdio: ["ignore", "ignore", "ignore", "ipc"], timeout: 30_000 });
    let passed = false, failedStage = "unknown";
    child.on("message", message => {
      if (message === "business-passed") passed = true;
      else if (message && typeof message === "object" && "failedStage" in message) failedStage = String(message.failedStage);
    });
    child.once("error", reject);
    child.once("exit", code => code === 0 && passed ? resolve() : reject(Error(`Upgrade business actor failed (${phase}/${failedStage})`)));
  });
  await run("business");
  expect(open(filename, structureFingerprint)).toBe(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
  await run("readback");
  expect(open(filename, structureFingerprint)).toBe(before);
  expect(verifyDatabase(filename, bundle()).status).toBe("verified");
}, 65_000);


it("appends risk deletion to the exact thirteen-step source and preserves risk/person/image history", () => {
  const filename = fixture(), current = bundle();
  const origin = current.manifest.upgradeOrigins!.find(item => item.baselineId === "fde-core-20261209-risk-people-images")!;
  expect(origin.stepCount).toBe(13);
  const historical = { ...current, manifestSha256: origin.manifestSha256,
    manifest: { ...current.manifest, baselineId: origin.baselineId, upgradeOrigins: undefined,
      steps: current.manifest.steps.slice(0, 13) }, steps: current.steps.slice(0, 13) };
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  open(filename, db => db.exec(`
    INSERT INTO customer_groups(id,name,normalized_name) VALUES(1,'Risk upgrade','risk upgrade');
    INSERT INTO projects(id,code,name,customer_group_id,owner_user_id) VALUES(1,'UP','Risk upgrade',1,1);
    INSERT INTO project_risks(id,project_id,code,description,owner_user_id,created_by) VALUES(1,1,'RISK-001','Preserved',1,1);
    INSERT INTO project_risk_collaborators(project_id,risk_id,user_id,created_by) VALUES(1,1,1,1);
    INSERT INTO project_risk_images(id,project_id,risk_id,key,uploaded_by,name,mime_type,size,sha256,storage_key,state,lease_until,created_at)
      VALUES(1,1,1,'synthetic-image',1,'synthetic.png','image/png',8,'synthetic-hash','risk-images/1/synthetic.png','active',0,100);
    INSERT INTO project_risk_image_files(storage_key,image_id) VALUES('risk-images/1/synthetic.png',1);
  `));
  const before = open(filename, db => ({ risks: db.prepare("SELECT * FROM project_risks").all(),
    people: db.prepare("SELECT * FROM project_risk_collaborators").all(),
    images: db.prepare("SELECT * FROM project_risk_images").all(),
    files: db.prepare("SELECT * FROM project_risk_image_files").all(),
    receipts: db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all() }));
  const marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  expect(upgradeDatabase(filename, current).status).toBe("upgraded");
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  const after = open(filename, db => ({ risks: db.prepare("SELECT * FROM project_risks").all(),
    people: db.prepare("SELECT * FROM project_risk_collaborators").all(),
    images: db.prepare("SELECT * FROM project_risk_images").all(),
    files: db.prepare("SELECT * FROM project_risk_image_files").all(),
    receipts: db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all() }));
  expect(after.people).toEqual(before.people);
  expect(after.images).toEqual(before.images);
  expect(after.files).toEqual(before.files);
  expect(after.receipts.slice(0, 13)).toEqual(before.receipts);
  expect(after.risks).toEqual(before.risks.map(row => ({ ...(row as object), deleted_at: null, deleted_by: null })));
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
});


it("rejects a prematurely altered known-prefix table rather than accepting the future shape", () => {
  const filename = fixture(); legacy(filename);
  open(filename, db => db.exec("ALTER TABLE project_risks ADD COLUMN deleted_at INTEGER"));
  const before = open(filename, structureFingerprint);
  expect(() => upgradeDatabase(filename, bundle())).toThrow("BOOTSTRAP_STRUCTURE_MISMATCH");
  expect(open(filename, structureFingerprint)).toBe(before);
});

it.each([
  { fixtureName: "bootstrap-library-repositories-20261210.json", stepCount: 16, expectedHash: "e3c05a8b1ba3a0199976dc5cdd9e91821ce08a3a92da09cb225420e1511b314e" },
  { fixtureName: "bootstrap-risk-materials-deletion-20261209.json", stepCount: 15, expectedHash: "4cc3521e813b5e6dafb432e0b8d66d6601def57959c1167f26ab07a5f5f97a2c" },
  { fixtureName: "bootstrap-quote-contract-20261209.json", stepCount: 11, expectedHash: "bb46d48491b33af40a4c9fe2ff0ad03080fbf81792786832d1ae6443c1115575" },
  { fixtureName: "bootstrap-risk-people-images-20261209.json", stepCount: 13, expectedHash: "cb1d0d2ba22b595c2956860c47e5e92ec54119e70e79509925cbabdd79622118" },
  { fixtureName: "bootstrap-risk-people-images-materials-20261209.json", stepCount: 14, expectedHash: "465fca6460f7d24564606317d050e223c428b8e76e15b63126d95d1611fa3f4c" },
])("upgrades exact $stepCount-step history, exercises material APIs after restart and preserves its recovery point", async ({ fixtureName, stepCount, expectedHash }) => {
  const current = bundle();
  const bytes = fs.readFileSync(path.resolve("tests/fixtures", fixtureName));
  const manifestSha256 = hash(bytes);
  expect(manifestSha256).toBe(expectedHash);
  const historical = { ...current, manifest: JSON.parse(bytes.toString("utf8")), manifestSha256,
    steps: current.steps.slice(0, stepCount) };
  expect(historical.manifest.steps).toEqual(current.manifest.steps.slice(0, stepCount));
  const filename = fixture(), checkpoint = fixture();
  initializeDatabase({ databasePath: filename, bundle: historical,
    adminUsername: "upgrade-admin", adminPassword: "Synthetic-Upgrade-2026!" });
  const marker = fs.readFileSync(`${filename}.fde-bootstrap.json`);
  const runMaterialPhase = async (phase: string) => {
    await new Promise<void>((resolve, reject) => {
      const child = fork(actor, [], { env: { ...process.env, FDE_UPGRADE_FIXTURE: filename, FDE_UPGRADE_PHASE: phase },
        stdio: ["ignore", "ignore", "ignore", "ipc"], timeout: 30_000 });
      let passed = false, stage = "unknown";
      child.on("message", message => {
        if (message === "business-passed") passed = true;
        else if (message && typeof message === "object" && "failedStage" in message) stage = String(message.failedStage);
      });
      child.once("error", reject);
      child.once("exit", code => code === 0 && passed ? resolve() : reject(Error(`Material upgrade actor failed (${phase}/${stage})`)));
    });
  };
  if (stepCount === 16) {
    open(filename, db => db.exec(`
      INSERT INTO customer_groups(id,name,normalized_name) VALUES(770,'Stage fixture','stage fixture');
      INSERT INTO projects(id,code,name,customer_group_id,owner_user_id) VALUES(770,'STAGE','Stage fixture',770,1);
      INSERT INTO source_documents(project_id,customer_group_id,source_type,title,created_by,occurred_at)
        VALUES(770,770,'manual','Historical document',1,1000);
    `));
  }
  if (stepCount === 14) await runMaterialPhase("materials-create");
  const users = open(filename, db => db.prepare("SELECT * FROM users").all());
  const db = new Database(filename);
  try { await db.backup(checkpoint); } finally { db.close(); }
  fs.copyFileSync(`${filename}.fde-bootstrap.json`, `${checkpoint}.fde-bootstrap.json`);
  expect(verifyDatabase(checkpoint, historical).status).toBe("verified");
  expect(() => verifyDatabase(filename, current)).toThrow("BOOTSTRAP_UPGRADE_REQUIRED");
  expect(upgradeDatabase(filename, current)).toMatchObject({ status: "upgraded", version: "20261223-customer-knowledge-revisions-v1" });
  expect(open(filename, db => db.prepare("SELECT * FROM users").all())).toEqual(users);
  expect(fs.readFileSync(`${filename}.fde-bootstrap.json`)).toEqual(marker);
  if (stepCount === 16) {
    expect(open(filename, db => db.prepare("SELECT title,material_stage FROM source_documents WHERE project_id=770").all()))
      .toEqual([{ title:"Historical document", material_stage:null }]);
  }
  const fingerprint = open(filename, structureFingerprint);
  for (const phase of stepCount === 14 ? ["materials-readback"] : ["materials-create", "materials-readback"]) {
    await runMaterialPhase(phase);
    expect(open(filename, structureFingerprint)).toBe(fingerprint);
    expect(verifyDatabase(filename, current).status).toBe("verified");
  }
  expect(upgradeDatabase(filename, current).status).toBe("verified");
  expect(verifyDatabase(checkpoint, historical).status).toBe("verified");
  expect(open(checkpoint, db => db.prepare("SELECT * FROM users").all())).toEqual(users);
}, 70_000);
