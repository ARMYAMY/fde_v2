import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { build } from "esbuild";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { beforeAll, expect, it } from "vitest";
import * as schema from "@db/schema";

const scripts = ["migrate-workspace-projects", "migrate-workspace-sources", "migrate-workspace-queues", "migrate-workspace-memory", "migrate-workspace-timeline", "migrate-workspace-plan", "migrate-workspace-ai-memory", "migrate-project-ai-assistant", "migrate-project-module-convergence", "migrate-ai-service"];
const root = path.join(process.env.FDE_TEST_ROOT!, "migrations", randomUUID());
const legacyTables = ["users", "customer_groups", "customers", "stages", "transcripts", "visit_summaries", "action_items", "milestones", "weekly_progress", "knowledge_chunks"];

beforeAll(async () => {
  fs.mkdirSync(root, { recursive: true });
  await build({entryPoints:[...scripts, "backup-sqlite", "migrate-password-change", "migrate-project-acceptance", "migrate-project-catalog", "migrate-project-key-items", "migrate-project-architecture", "migrate-project-tech-stack", "migrate-requirement-stage", "migrate-customer-master-profile", "migrate-access-requests"].map(name=>`db/${name}.ts`),outdir:path.join(root,"tools"),bundle:true,packages:"external",platform:"node",format:"esm",outExtension:{".js":".mjs"},logLevel:"silent"});
});

function command(name: string, filename: string, extra: Record<string,string> = {}, success = true) {
  const result=spawnSync(process.execPath,[path.join(root,"tools",`${name}.mjs`)],{env:{...process.env,DATABASE_PATH:filename,...extra},encoding:"utf8",timeout:30_000,maxBuffer:1024*1024});
  if (result.error) throw result.error;
  if (success && result.status !== 0) throw Error(`${name} failed: ${result.stderr}`);
  return result;
}

async function legacyFixture(filename: string) {
  const selected={users:schema.users,customerGroups:schema.customerGroups,customers:schema.customers,stages:schema.stages,transcripts:schema.transcripts,visitSummaries:schema.visitSummaries,actionItems:schema.actionItems,milestones:schema.milestones,weeklyProgress:schema.weeklyProgress,knowledgeChunks:schema.knowledgeChunks};
  const db=new Database(filename);
  try {
    for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(selected)))db.exec(sql);
    db.exec(`
      INSERT INTO users(id,username,password_hash,role,status) VALUES (1,'fixture-owner','not-a-real-password','admin','approved'),(2,'fixture-disabled','not-a-real-password','user','disabled');
      INSERT INTO customer_groups(id,name,normalized_name) VALUES (1,'Synthetic customer','synthetic');
      INSERT INTO customers(id,slug,name,data,customer_group_id) VALUES (1,'fixture-visit','Synthetic visit','{}',1);
      INSERT INTO transcripts(customer_id,content) VALUES (1,'Synthetic historical transcript');
      INSERT INTO visit_summaries(customer_id,summary_json,prompt_version,model,input_hash) VALUES (1,'{}','fixture','fixture','fixture');
      INSERT INTO action_items(customer_group_id,source_visit_id,fingerprint,content,owner) VALUES (1,1,'fixture-action','Preserve this action','us');
      INSERT INTO milestones(customer_id,title,date) VALUES (1,'Preserve milestone','2026-11-01');
      INSERT INTO weekly_progress(customer_id,week_start,our_action) VALUES (1,'2026-11-02','Preserve weekly progress');
      INSERT INTO knowledge_chunks(source_key,source_type,source_id,title,content,content_hash) VALUES ('fixture','visit',1,'Preserve knowledge','Synthetic knowledge','fixture');
      ALTER TABLE action_items DROP COLUMN project_id;
      ALTER TABLE milestones DROP COLUMN project_id;
      ALTER TABLE weekly_progress DROP COLUMN project_id;
    `);
  } finally { db.close(); }
}

it("adds customer profiles to a legacy database without changing the existing customer or visit", async () => {
  const filename = path.join(root, "customer-master-legacy.sqlite");
  await legacyFixture(filename);
  const db = new Database(filename);
  try {
    const groups = db.prepare("SELECT * FROM customer_groups").all();
    const visits = db.prepare("SELECT * FROM customers").all();
    command("migrate-customer-master-profile", filename);
    db.prepare("INSERT INTO customer_master_profiles(customer_group_id,industry,initial_follower_user_id) VALUES(1,?,1)").run("软件");
    command("migrate-customer-master-profile", filename);
    expect(db.prepare("SELECT * FROM customer_groups").all()).toEqual(groups);
    expect(db.prepare("SELECT * FROM customers").all()).toEqual(visits);
    expect(db.prepare("SELECT industry,initial_follower_user_id FROM customer_master_profiles").all())
      .toEqual([{ industry: "软件", initial_follower_user_id: 1 }]);
    expect(db.prepare("SELECT count(*) FROM schema_migrations WHERE id=?").pluck().get("20261203_customer_master_profiles_v1")).toBe(1);
  } finally {
    db.close();
  }
});

it("adds the password flag twice without invalidating existing users or clearing a later reset", async () => {
  const filename = path.join(root, "account.sqlite");
  await legacyFixture(filename);
  const db = new Database(filename);
  try {
    db.exec("ALTER TABLE users DROP COLUMN must_change_password");
    command("migrate-password-change", filename);
    expect(db.prepare("SELECT must_change_password,token_version FROM users WHERE id=1").get())
      .toEqual({ must_change_password: 0, token_version: 0 });
    db.exec("UPDATE users SET must_change_password=1 WHERE id=1");
    command("migrate-password-change", filename);
    expect(db.prepare("SELECT must_change_password FROM users WHERE id=1").pluck().get()).toBe(1);
  } finally { db.close(); }
});

function snapshot(filename: string, tables?: string[]) {
  const db=new Database(filename,{readonly:true,fileMustExist:true});
  try {
    expect(db.pragma("quick_check",{simple:true})).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    const names=tables ?? (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[]).map(row=>row.name);
    return Object.fromEntries(names.map(table=>{
      if(!/^[a-z_]+$/.test(table))throw Error("Invalid fixture table");
      const rows=db.prepare(`SELECT * FROM "${table}" ORDER BY 1`).all() as Record<string,unknown>[];
      return [table,rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!(tables && key==="project_id"))))];
    }));
  } finally { db.close(); }
}

it("adds the blocked flag and seven stages without changing existing projects, and is repeatable", async () => {
  const filename = path.join(root, "catalog-legacy.sqlite");
  await legacyFixture(filename);
  command(scripts[0], filename);
  const db = new Database(filename);
  try {
    db.prepare(`INSERT INTO projects (id,code,customer_group_id,name,business_type,owner_user_id,status)
      VALUES (1,'CAT-1',1,'Original project','project',1,'on_hold')`).run();
    db.prepare(`INSERT INTO stages (name,"order",color,is_default,stage_type)
      VALUES ('需求分析',1,'#111111',0,'project')`).run();
    const before = db.prepare("SELECT * FROM projects WHERE id=1").get() as Record<string, unknown>;
    command("migrate-project-catalog", filename);
    const after = db.prepare("SELECT * FROM projects WHERE id=1").get() as Record<string, unknown>;
    expect(after).toEqual({ ...before, is_blocked: 0 });
    const stages = db.prepare("SELECT name FROM stages WHERE stage_type='project'").all() as {name:string}[];
    expect(stages.filter(row => row.name === "需求分析")).toHaveLength(1);
    expect(stages.map(row => row.name)).toEqual(expect.arrayContaining([
      "产品定位", "需求分析", "原型设计", "程序开发", "软件测试", "部署上线", "持续迭代",
    ]));
    db.prepare("UPDATE projects SET is_blocked=1 WHERE id=1").run();
    command("migrate-project-catalog", filename);
    expect(db.prepare("SELECT is_blocked FROM projects WHERE id=1").pluck().get()).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM stages WHERE stage_type='project'").pluck().get()).toBe(stages.length);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
});

it("runs all shipped project/config migrations twice without changing legacy records or duplicating events",async()=>{
  const filename=path.join(root,"legacy.sqlite"); await legacyFixture(filename);
  const original=snapshot(filename,legacyTables);
  command(scripts[0],filename);
  const db=new Database(filename);
  db.exec(`INSERT INTO projects(id,code,customer_group_id,name,owner_user_id) VALUES (1,'FIXTURE-001',1,'Synthetic project',1);
    INSERT INTO project_state_history(project_id,change_type,reason,changed_by) VALUES (1,'status','Synthetic historical change',1);`);
  db.close();
  for(const name of scripts.slice(1))command(name,filename);
  expect(snapshot(filename,legacyTables)).toEqual(original);
  const once=snapshot(filename);
  expect(once.schema_migrations).toHaveLength(10);
  expect(once.schema_migrations).toContainEqual(expect.objectContaining({id:"20261203_requirement_task_deletion_v1"}));
  expect(once.project_events).toHaveLength(1);
  expect(once.action_items[0].project_id).toBeNull();
  expect(once.users.find(row=>row.id===2)?.status).toBe("disabled");
  for(const name of scripts)command(name,filename);
  expect(snapshot(filename)).toEqual(once);
},60_000);

it("backs up a live WAL database with the shipped tool, restores it, and refuses overwrite",async()=>{
  const filename=path.join(root,"wal.sqlite");await legacyFixture(filename);
  const live=new Database(filename);live.pragma("journal_mode = WAL");live.pragma("wal_autocheckpoint = 0");
  const backup=path.join(root,"online-backup.sqlite"), restored=path.join(root,"restored.sqlite");
  try {
    live.prepare("INSERT INTO transcripts(customer_id,content) VALUES (?,?)").run(2,"Committed WAL-only fixture");
    expect(fs.statSync(`${filename}-wal`).size).toBeGreaterThan(0);
    const atBackup=snapshot(filename);
    command("backup-sqlite",filename,{SOURCE_DATABASE_PATH:filename,BACKUP_DATABASE_PATH:backup});
    live.prepare("UPDATE transcripts SET content=? WHERE customer_id=2").run("Changed after backup");
    fs.copyFileSync(backup,restored,fs.constants.COPYFILE_EXCL);
    expect(snapshot(restored)).toEqual(atBackup);
    const bytes=fs.readFileSync(backup);
    expect(command("backup-sqlite",filename,{SOURCE_DATABASE_PATH:filename,BACKUP_DATABASE_PATH:backup},false).status).not.toBe(0);
    expect(fs.readFileSync(backup)).toEqual(bytes);
    expect(command("backup-sqlite",filename,{SOURCE_DATABASE_PATH:filename,BACKUP_DATABASE_PATH:filename},false).status).not.toBe(0);
  } finally {live.close();}
},60_000);


it("adds acceptance idempotently and preserves old long text and later writes", async () => {
  const filename = path.join(root, "acceptance.sqlite");
  const db = new Database(filename);
  try {
    db.exec("CREATE TABLE projects(id INTEGER PRIMARY KEY, background TEXT)");
    const legacy = "旧".repeat(900);
    db.prepare("INSERT INTO projects VALUES(1, ?)").run(legacy);
    command("migrate-project-acceptance", filename);
    expect(db.prepare("SELECT * FROM projects").get()).toEqual({id:1,background:legacy,acceptance:null});
    db.prepare("UPDATE projects SET acceptance=?").run("已保存完成标准");
    command("migrate-project-acceptance", filename);
    expect(db.prepare("SELECT * FROM projects").get()).toEqual({id:1,background:legacy,acceptance:"已保存完成标准"});
    expect(db.prepare("SELECT count(*) FROM schema_migrations").pluck().get()).toBe(1);
  } finally { db.close(); }
  const reopened = new Database(filename, {readonly:true});
  try { expect(reopened.prepare("SELECT acceptance FROM projects").pluck().get()).toBe("已保存完成标准"); }
  finally { reopened.close(); }
});


it("adds key items to an old project database, preserves tombstones and is repeatable on fresh schemas", async()=>{
  const filename=path.join(root,"key-items-legacy.sqlite");
  await legacyFixture(filename);command(scripts[0],filename);
  const db=new Database(filename);
  try {
    db.exec("INSERT INTO projects(id,code,customer_group_id,name,owner_user_id) VALUES(1,'KEY-MIG',1,'Preserve project',1)");
    const before=db.prepare("SELECT * FROM projects").all();
    command("migrate-project-key-items",filename);
    db.exec("INSERT INTO project_key_items(project_id,key,text,initial_text,last_operation,created_by,updated_by,created_at,updated_at,deleted_at,version) VALUES(1,'fixture-key','Preserve item','Initial','op',1,1,1,2,2,1)");
    const item=db.prepare("SELECT * FROM project_key_items").get();
    command("migrate-project-key-items",filename);
    expect(db.prepare("SELECT * FROM projects").all()).toEqual(before);
    expect(db.prepare("SELECT * FROM project_key_items").get()).toEqual(item);
    expect(db.prepare("SELECT count(*) FROM schema_migrations WHERE id='20261201_project_key_items_v1'").pluck().get()).toBe(1);
    expect(()=>db.exec("INSERT INTO project_key_items(project_id,key,text,initial_text,last_operation,created_by,updated_by,created_at,updated_at) VALUES(1,'fixture-key','','','op',1,1,3,3)")).toThrow();
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {db.close();}
  const fresh=path.join(root,"key-items-fresh.sqlite"), current=new Database(fresh);
  try {
    for(const sql of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}),await generateSQLiteDrizzleJson(schema)))current.exec(sql);
    command("migrate-project-key-items",fresh);command("migrate-project-key-items",fresh);
    expect(current.prepare("SELECT * FROM project_key_items").all()).toEqual([]);
  } finally {current.close();}
});

it("adds tech stacks and keeps existing project data, row order and replay receipts on a second migration", async () => {
  const filename = path.join(root, "tech-stack-legacy.sqlite");
  await legacyFixture(filename);
  command(scripts[0], filename);
  const db = new Database(filename);
  const rows = JSON.stringify([{ item: "Backend" }, { item: "Frontend" }]);
  try {
    db.exec("INSERT INTO projects(id,code,customer_group_id,name,owner_user_id) VALUES(1,'STACK-MIG',1,'Keep project',1)");
    const projectsBefore = db.prepare("SELECT * FROM projects").all();
    command("migrate-project-tech-stack", filename);
    expect(db.prepare("SELECT * FROM project_tech_stacks").all()).toEqual([]);
    db.prepare("INSERT INTO project_tech_stacks(project_id,version,rows_json) VALUES(1,1,?)").run(rows);
    db.exec("INSERT INTO project_tech_stack_operations VALUES(1,1,'op',0,'hash')");
    command("migrate-project-tech-stack", filename);
    expect(db.prepare("SELECT * FROM projects").all()).toEqual(projectsBefore);
    expect(db.prepare("SELECT COUNT(*) FROM schema_migrations WHERE id='20261202_project_tech_stack_v1'").pluck().get()).toBe(1);
    expect(() => db.exec("INSERT INTO project_tech_stack_operations VALUES(1,1,'op',1,'changed')")).toThrow();
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  const reopened = new Database(filename, { readonly: true });
  try {
    expect(reopened.prepare("SELECT * FROM project_tech_stacks").all())
      .toEqual([{ project_id: 1, version: 1, rows_json: rows }]);
    expect(reopened.prepare("SELECT * FROM project_tech_stack_operations").all()).toEqual([
      { project_id: 1, actor_id: 1, operation_id: "op", expected_version: 0, payload_hash: "hash" },
    ]);
  } finally { reopened.close(); }
});

it("preserves a fresh Drizzle schema when the tech stack expansion is reapplied", async () => {
  const filename = path.join(root, "tech-stack-fresh.sqlite");
  const db = new Database(filename);
  try {
    const statements = await generateSQLiteMigration(
      await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema)
    );
    for (const statement of statements) db.exec(statement);
    const tables = () => db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE name LIKE 'project_tech_stack%' ORDER BY name"
    ).all();
    const before = tables();
    expect(before).toHaveLength(2);
    command("migrate-project-tech-stack", filename);
    command("migrate-project-tech-stack", filename);
    expect(tables()).toEqual(before);
    expect(db.prepare("SELECT * FROM project_tech_stack_operations").all()).toEqual([]);
  } finally { db.close(); }
});

it("adds architecture metadata idempotently and retains history across database reopen", async () => {
  const filename = path.join(root, "architecture-legacy.sqlite");
  await legacyFixture(filename); command(scripts[0], filename);
  const db = new Database(filename);
  try {
    db.exec("INSERT INTO projects(id,code,customer_group_id,name,owner_user_id) VALUES(1,'ARCH-MIG',1,'Preserve project',1)");
    const before = db.prepare("SELECT * FROM projects").all();
    command("migrate-project-architecture", filename);
    db.exec(`INSERT INTO project_architecture_files(project_id,key,draft_id,name,mime_type,size,sha256,storage_key,state,uploaded_by,created_at,expires_at) VALUES(1,'image','draft','system.png','image/png',8,'hash','architecture/1/example.png','published',1,1,2);
      INSERT INTO project_architecture_collections VALUES(1,1);
      INSERT INTO project_architecture_revisions(project_id,version,operation_id,request_hash,snapshot,created_by,created_at) VALUES(1,1,'operation','request','{"system":["image"],"business":[]}',1,1);`);
    const files = db.prepare("SELECT * FROM project_architecture_files").all();
    const history = db.prepare("SELECT * FROM project_architecture_revisions").all();
    command("migrate-project-architecture", filename);
    expect(db.prepare("SELECT * FROM projects").all()).toEqual(before);
    expect(db.prepare("SELECT * FROM project_architecture_files").all()).toEqual(files);
    expect(db.prepare("SELECT * FROM project_architecture_revisions").all()).toEqual(history);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  const reopened = new Database(filename, { readonly: true });
  try { expect(reopened.prepare("SELECT version FROM project_architecture_collections").pluck().get()).toBe(1); }
  finally { reopened.close(); }
  const fresh = new Database(path.join(root, "architecture-fresh.sqlite"));
  try {
    for (const statement of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema))) fresh.exec(statement);
    command("migrate-project-architecture", fresh.name); command("migrate-project-architecture", fresh.name);
    expect(fresh.prepare("SELECT * FROM project_architecture_files").all()).toEqual([]);
  } finally { fresh.close(); }
});

it("backfills the first same-project task's phase once and preserves subsequent edits after reopening", () => {
  const filename = path.join(root, "requirements-stage.sqlite");
  const db = new Database(filename);
  try {
    db.exec(`
      CREATE TABLE requirements(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL);
      CREATE TABLE project_plan_items(id INTEGER PRIMARY KEY, project_id INTEGER, item_type TEXT, parent_id INTEGER, title TEXT);
      CREATE TABLE project_task_requirement_links(project_id INTEGER, task_id INTEGER, requirement_id INTEGER);
      INSERT INTO requirements VALUES(1,1),(2,1),(3,1),(4,1),(5,1);
      INSERT INTO project_plan_items VALUES
        (1,1,'phase',NULL,'部署上线'),(2,1,'phase',NULL,'软件测试'),(3,1,'phase',NULL,'旧自定义阶段'),
        (4,2,'phase',NULL,'程序开发'),(10,1,'task',1,'A'),(11,1,'task',2,'B'),
        (12,1,'task',3,'C'),(13,1,'task',1,'D'),(14,1,'task',4,'E'),(15,2,'task',4,'F');
      INSERT INTO project_task_requirement_links VALUES (1,11,1),(1,10,1),(1,12,2),(1,13,2),(1,14,3),(2,15,4);
    `);
    command("migrate-requirement-stage", filename);
    expect(db.prepare("SELECT stage FROM requirements ORDER BY id").pluck().all()).toEqual([
      "部署上线", "产品定位", "产品定位", "产品定位", "产品定位",
    ]);
    db.exec("UPDATE requirements SET stage='持续迭代' WHERE id=1; INSERT INTO requirements(id, project_id) VALUES(6,1)");
  } finally { db.close(); }
  command("migrate-requirement-stage", filename);
  const reopened = new Database(filename, { readonly: true });
  try {
    expect(reopened.prepare("SELECT stage FROM requirements WHERE id IN (1,6) ORDER BY id").pluck().all())
      .toEqual(["持续迭代", "产品定位"]);
    expect(reopened.prepare("SELECT count(*) FROM schema_migrations WHERE id='20261203_requirement_stage_v1'").pluck().get()).toBe(1);
  } finally { reopened.close(); }
});

it("rolls back an incomplete historical plan schema and allows a pre-plan database to migrate", () => {
  const filename = path.join(root, "requirements-stage-before-plan.sqlite");
  const db = new Database(filename);
  try {
    db.exec("CREATE TABLE requirements(id INTEGER PRIMARY KEY); INSERT INTO requirements VALUES(1); CREATE TABLE project_plan_items(id INTEGER)");
    expect(command("migrate-requirement-stage", filename, {}, false).status).not.toBe(0);
    expect(db.prepare("SELECT * FROM requirements").all()).toEqual([{ id: 1 }]);
    // The failed DDL did not consume the one-time backfill.
    db.exec("DROP TABLE project_plan_items");
    command("migrate-requirement-stage", filename);
    expect(db.prepare("SELECT stage FROM requirements").pluck().get()).toBe("产品定位");
  } finally { db.close(); }
});

it("preserves historical requests and permits only one pending request per applicant and object", async () => {
  const filename = path.join(root, "access-requests.sqlite");
  await legacyFixture(filename);
  command("migrate-access-requests", filename);
  const db = new Database(filename);
  try {
    const request = db.prepare("INSERT INTO access_requests(applicant_id, object_type, object_id, reason) VALUES (1, ?, 1, 'fixture')");
    request.run("customer");
    expect(() => request.run("customer")).toThrow(/UNIQUE constraint/);
    request.run("project");
    db.exec("UPDATE access_requests SET status='rejected', processed_by=1, processed_at=unixepoch() WHERE object_type='customer'");
    request.run("customer");
    command("migrate-access-requests", filename);
    expect(db.prepare("SELECT status FROM access_requests ORDER BY id").pluck().all())
      .toEqual(["rejected", "pending", "pending"]);
    expect(db.prepare("SELECT username FROM users WHERE id=1").pluck().get()).toBe("fixture-owner");
  } finally {
    db.close();
  }
});
