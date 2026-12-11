import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { initializeDatabase, readBootstrapBundle, structureFingerprint, upgradeDatabase, verifyDatabase } from "../../db/bootstrap/initialize";

const current = () => readBootstrapBundle(path.resolve("db/bootstrap"));
const text = "原稿保持：Ａ🙂e\u0301\n第二行不得改写。";
const fixture = () => {
  const root = path.join(process.env.FDE_TEST_ROOT!, "material-bootstrap", randomUUID());
  fs.mkdirSync(root, { recursive: true });
  return path.join(root, "fixture.sqlite");
};
function historical(name: string) {
  const bytes = fs.readFileSync(path.resolve("tests/fixtures", name));
  const manifest = JSON.parse(bytes.toString("utf8"));
  return { ...current(), manifest, manifestSha256: createHash("sha256").update(bytes).digest("hex"),
    steps: current().steps.slice(0, manifest.steps.length) };
}
function seed(filename: string) {
  const db = new Database(filename);
  try {
    db.pragma("foreign_keys = ON");
    db.exec(`INSERT INTO customer_groups(id,name,normalized_name) VALUES(1,'合成客户','fixture');
      INSERT INTO customers(id,slug,name,data,user_id,customer_group_id,visit_number) VALUES
        (1,'registered-first','合成拜访','{"human":"keep"}',1,1,1),
        (2,'transcript-only','历史拜访','{}',1,1,2);
      INSERT INTO transcripts(customer_id,content,source) VALUES(2,'没有登记版本的历史原文','paste');`);
    const insert = db.prepare("INSERT INTO customer_visit_materials(visit_id,version,content,file_name,participants,request_hash) VALUES(1,?,?,?,?,?)");
    insert.run(1, text, "first.txt", "合成参与人", "original-hash");
    insert.run(2, "另一个真实登记版本", "second.txt", null, "second-hash");
  } finally { db.close(); }
}
function snapshot(filename: string) {
  const db = new Database(filename, { readonly: true });
  try { return {
    customers: db.prepare("SELECT * FROM customers ORDER BY id").all(),
    materials: db.prepare("SELECT * FROM customer_visit_materials ORDER BY visit_id,version").all(),
    transcripts: db.prepare("SELECT * FROM transcripts ORDER BY id").all(),
    users: db.prepare("SELECT * FROM users ORDER BY id").all(),
    receipts: db.prepare("SELECT * FROM fde_bootstrap_steps ORDER BY sequence").all(),
  }; } finally { db.close(); }
}

it.each([
  "bootstrap-risk-materials-deletion-20261209.json",
  "bootstrap-library-repositories-20261210.json",
  "bootstrap-library-upload-stage-20261210.json",
])("preserves %s data and history while mapping only real registered materials", name => {
  const file = fixture(), origin = historical(name);
  initializeDatabase({ databasePath: file, bundle: origin, adminUsername: "material-admin", adminPassword: "Synthetic-Material-2026!" });
  seed(file);
  const before = snapshot(file), marker = fs.readFileSync(`${file}.fde-bootstrap.json`);
  expect(upgradeDatabase(file, current()).status).toBe("upgraded");
  const after = snapshot(file);
  expect(after.customers).toEqual(before.customers);
  expect(after.materials).toEqual(before.materials);
  expect(after.transcripts).toEqual(before.transcripts);
  expect(after.users).toEqual(before.users);
  expect(after.receipts.slice(0, before.receipts.length)).toEqual(before.receipts);
  expect(fs.readFileSync(`${file}.fde-bootstrap.json`)).toEqual(marker);
  const db = new Database(file);
  try {
    expect(db.prepare("SELECT material_version FROM customer_visit_material_versions ORDER BY material_version").pluck().all()).toEqual([1, 2]);
    expect(db.prepare("SELECT submission_id FROM customer_visit_material_batches ORDER BY id").pluck().all())
      .toEqual(["registered-first", "registered-first:material-version:2"]);
    expect(db.prepare("SELECT COUNT(*) FROM customer_visit_material_versions WHERE visit_id=2").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM analysis_tasks").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM customer_visit_analysis_history").pluck().get()).toBe(0);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  expect(verifyDatabase(file, current()).status).toBe("verified");
  const once = snapshot(file);
  expect(upgradeDatabase(file, current()).status).toBe("verified");
  expect(snapshot(file)).toEqual(once);
});

it("creates complete material relationships for an empty database and rejects cross-visit bindings atomically", () => {
  const file = fixture();
  initializeDatabase({ databasePath: file, bundle: current(), adminUsername: "material-admin", adminPassword: "Synthetic-Material-2026!" });
  const db = new Database(file);
  try {
    db.pragma("foreign_keys = ON");
    for (const table of ["customer_visit_material_batches", "customer_visit_material_versions", "customer_visit_material_runs", "customer_visit_analysis_history"])
      expect(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    db.exec(`INSERT INTO customer_groups(id,name,normalized_name) VALUES(1,'合成客户','fixture');
      INSERT INTO customers(id,slug,name,data,user_id,customer_group_id) VALUES(1,'first','一','{}',1,1),(2,'second','二','{}',1,1);
      INSERT INTO customer_visit_materials(visit_id,version,content,request_hash) VALUES(1,1,'登记原文','hash');
      INSERT INTO customer_visit_material_batches(id,visit_id,submission_id,request_hash,created_by) VALUES(1,1,'submission','hash',1);
      INSERT INTO customer_visit_material_versions(visit_id,material_version,batch_id) VALUES(1,1,1);`);
    expect(() => db.transaction(() => {
      db.exec("INSERT INTO analysis_tasks(id,type,customer_id,customer_group_id,created_by) VALUES(1,'visit_analysis',2,1,1)");
      db.exec("INSERT INTO customer_visit_material_runs(task_id,customer_group_id,visit_id,material_version,batch_id,request_id,requested_by) VALUES(1,1,2,1,1,'wrong-visit',1)");
    }).immediate()).toThrow("FOREIGN KEY");
    expect(db.prepare("SELECT COUNT(*) FROM analysis_tasks").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM customer_visit_material_runs").pluck().get()).toBe(0);
    expect(db.prepare("SELECT content FROM customer_visit_materials").pluck().get()).toBe("登记原文");
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  expect(verifyDatabase(file, current()).status).toBe("verified");
});

it("rolls back mapping, schema and receipts together when the final upgrade step fails", () => {
  const file = fixture(), origin = historical("bootstrap-risk-materials-deletion-20261209.json");
  initializeDatabase({ databasePath: file, bundle: origin, adminUsername: "material-admin", adminPassword: "Synthetic-Material-2026!" });
  seed(file);
  const before = snapshot(file);
  const db = new Database(file), structure = structureFingerprint(db); db.close();
  const broken = structuredClone(current());
  // The reference database has no materials, so admission succeeds. Only the
  // real legacy rows reach this invalid task FK after DDL and backfill ran.
  broken.steps.at(-1)!.sql += `
    INSERT INTO customer_visit_material_runs(task_id,customer_group_id,visit_id,material_version,batch_id,request_id,requested_by)
    SELECT -999999,c.customer_group_id,m.visit_id,m.version,v.batch_id,'synthetic-failure',c.user_id
    FROM customer_visit_materials m JOIN customers c ON c.id=m.visit_id
    JOIN customer_visit_material_versions v ON v.visit_id=m.visit_id AND v.material_version=m.version LIMIT 1;`;
  expect(() => upgradeDatabase(file, broken)).toThrow();
  expect(snapshot(file)).toEqual(before);
  const after = new Database(file);
  try { expect(structureFingerprint(after)).toBe(structure); } finally { after.close(); }
  expect(verifyDatabase(file, origin).status).toBe("verified");
  expect(upgradeDatabase(file, current()).status).toBe("upgraded");
});
