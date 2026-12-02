// Synthetic, single-writer GitHub CI rehearsal. All persistent paths are fixed
// container mount points; never run against a host installation or live data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

// The runner forwards only this marker. A raw exception can contain SQL data,
// a config value or a full child command, so never include messages or stacks.
let stage = "isolation";
process.on("uncaughtException", error => {
  const code = /^(?:BOOTSTRAP_[A-Z_]+|SQLITE_[A-Z_]+|ERR_ASSERTION|EACCES|ENOENT|EEXIST|EROFS|ETIMEDOUT)$/.test(error?.code ?? "")
    ? error.code : "FAILED";
  console.error(`FDE_BUSINESS_ERROR ${stage}-${code}`);
  process.exitCode = 1;
});
const mode = process.argv.slice(2).join(" ");
assert.ok(["serve first", "backup", "serve restored"].includes(mode));
assert.ok(process.platform === "linux" && process.getuid() === 65534 && process.env.FDE_INTEGRATION_CI === "1");
process.umask(0o077);
const release = "/relocated/fde";
const data = "/data";
const checkpoint = "/checkpoint";
const commit = process.env.FDE_RELEASE_COMMIT;
const tree = process.env.FDE_SOURCE_TREE;
assert.match(commit ?? "", /^[0-9a-f]{40}$/);
assert.match(tree ?? "", /^[0-9a-f]{40}$/);
const mountInfo = fs.readFileSync("/proc/self/mountinfo", "utf8").trim().split("\n");
function requireMount(target, access) {
  // All expected targets are fixed, whitespace-free paths in fresh containers.
  const entry = mountInfo.map(line => line.split(" ")).find(fields => fields[4] === target);
  assert.ok(entry?.[5].split(",").includes(access), `Expected ${target} mount to be ${access}`);
}
requireMount(release, "ro");
requireMount(data, mode === "backup" ? "ro" : "rw");
if (mode !== "serve first") requireMount(checkpoint, mode === "backup" ? "rw" : "ro");

const node = path.join(release, "runtime/node");
assert.equal(process.execPath, node);
const dbName = "database/fde.sqlite";
const markerName = dbName + ".fde-bootstrap.json";
const configName = "application.env";
const env = {
  PATH: "/usr/bin:/bin", HOME: data, TMPDIR: path.join(data, "tmp"),
  XDG_CACHE_HOME: path.join(data, "tmp/cache"), DOTENV_CONFIG_PATH: path.join(data, configName),
  DATABASE_PATH: path.join(data, dbName), PROJECT_FILE_ROOT: path.join(data, "files"),
  FDE_EXPECT_COMMIT: commit, FDE_EXPECT_TREE: tree, PORT: "18080", FDE_BIND_HOST: "127.0.0.1",
};
const releaseRecord = JSON.parse(fs.readFileSync(path.join(release, "release-manifest.json"), "utf8"));
assert.equal(releaseRecord.commit, commit);
assert.equal(releaseRecord.sourceTree, tree);
assert.equal(releaseRecord.bootstrap.available, true);

function copyFile(source, target) {
  const st = fs.lstatSync(source);
  assert.ok(st.isFile() && st.nlink === 1 && fs.realpathSync(source) === source, "Expected private regular source file");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
}
function digest(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function bootstrap(command, extraEnv = {}) {
  stage = "bootstrap-" + command;
  const result = spawnSync(node, [path.join(release, "tools/bootstrap/cli.mjs"), command], {
    env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const refused = result.stderr.match(/"code":"(BOOTSTRAP_[A-Z_]+)"/);
    throw Object.assign(new Error("Bootstrap failed"), { code: refused?.[1] });
  }
}
function initDirs() {
  stage = "fresh-data";
  assert.deepEqual(fs.readdirSync(data), [], "Data mount must be fresh");
  for (const name of ["database", "files", "tmp"]) fs.mkdirSync(path.join(data, name), { mode: 0o700 });
}
function serve() {
  bootstrap("verify");
  // Replace the harness process. Docker's init delivers SIGTERM to the
  // packaged entrypoint and reaps children on container shutdown.
  const launcher = path.join(release, "bin/fde");
  stage = "launch";
  process.execve("/bin/sh", ["sh", launcher], env);
}
const Database = createRequire(path.join(release, "package.json"))("better-sqlite3");
// Record only DDL fingerprints on the synthetic live volume. If normal use
// adds or modifies a schema object, distinguish it from damage during backup.
function schemaObjects(db) {
  return Object.fromEntries(db.prepare(`SELECT name,sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name`).all()
    .map(({ name, sql }) => [name, createHash("sha256").update(sql).digest("hex")]));
}
function compareSchema(db) {
  const before = JSON.parse(fs.readFileSync(path.join(data, "initial-schema.json"), "utf8"));
  const after = schemaObjects(db);
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[name] === after[name]) continue;
    const kind = !Object.hasOwn(before, name) ? "added" : !Object.hasOwn(after, name) ? "removed" : "changed";
    const identifier = /^[a-z_][a-z0-9_]{0,79}$/i.test(name) ? name : "nonstandard_identifier";
    console.log(`FDE_BUSINESS_SCHEMA_CHANGE ${kind} ${identifier}`);
  }
}
function readAttachments(db) {
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const refs = db.prepare("SELECT storage_key AS key, file_sha256 AS hash FROM source_documents WHERE storage_key IS NOT NULL ORDER BY storage_key").all();
  assert.equal(refs.length, 1, "Expected the one attachment uploaded through the rehearsal UI");
  return refs;
}
function attachmentName(ref) {
  assert.match(ref.key, /^\d+\/[a-f0-9-]{36}\.(?:pdf|docx|xlsx|xls|png|jpe?g|webp)$/);
  assert.match(ref.hash, /^[a-f0-9]{64}$/);
  return path.join("files", ref.key);
}

if (mode === "serve first") {
  initDirs();
  const username = process.env.FDE_PROBE_USERNAME, password = process.env.FDE_PROBE_PASSWORD_INITIAL;
  assert.ok(username && password, "Missing synthetic first-login credentials");
  // One generated config belongs to the first instance. The recovered instance
  // must load that exact config from the checkpoint, including its APP_SECRET.
  const config = [`APP_SECRET=${randomBytes(32).toString("hex")}`,
    "FEATURE_PROJECT_SPACE=true", "FEATURE_PROJECT_MEMORY_WRITE=true", ""].join("\n");
  fs.writeFileSync(env.DOTENV_CONFIG_PATH, config, { flag: "wx", mode: 0o600 });
  bootstrap("init", { FDE_BOOTSTRAP_ADMIN_NAME: username, FDE_BOOTSTRAP_ADMIN_PASSWORD: password });
  stage = "initial-schema";
  const initialDb = new Database(env.DATABASE_PATH, { readonly: true, fileMustExist: true });
  try {
    fs.writeFileSync(path.join(data, "initial-schema.json"), JSON.stringify(schemaObjects(initialDb)), { flag: "wx", mode: 0o600 });
  } finally { initialDb.close(); }
  serve();
} else if (mode === "backup") {
  stage = "cold-backup";
  assert.deepEqual(fs.readdirSync(checkpoint), [], "Checkpoint mount must be fresh");
  // Source is already stopped and mounted read-only. Copy its cold database
  // and any outstanding WAL together. SQLite can rebuild its transient shared
  // memory index in private scratch, without touching the source.
  const scratch = fs.mkdtempSync("/tmp/fde-cold-");
  const working = path.join(scratch, "source.sqlite");
  copyFile(env.DATABASE_PATH, working);
  if (fs.existsSync(env.DATABASE_PATH + "-wal")) copyFile(env.DATABASE_PATH + "-wal", working + "-wal");
  fs.mkdirSync(path.join(checkpoint, "database"), { mode: 0o700 });
  const snapshotDb = path.join(checkpoint, dbName);
  const db = new Database(working, { fileMustExist: true });
  let refs;
  try {
    compareSchema(db);
    refs = readAttachments(db);
    await db.backup(snapshotDb);
  } finally { db.close(); }
  const hashes = { [dbName]: digest(snapshotDb) };
  for (const name of [markerName, configName]) {
    copyFile(path.join(data, name), path.join(checkpoint, name));
    hashes[name] = digest(path.join(data, name));
    assert.equal(digest(path.join(checkpoint, name)), hashes[name]);
  }
  for (const ref of refs) {
    const name = attachmentName(ref);
    copyFile(path.join(data, name), path.join(checkpoint, name));
    hashes[name] = ref.hash;
    assert.equal(digest(path.join(checkpoint, name)), ref.hash, "Backup attachment differs from database digest");
  }
  // Only complete checkpoints have a manifest. No secret, file body or token
  // leaves these temporary runner mounts.
  fs.writeFileSync(path.join(checkpoint, "checkpoint.json"), JSON.stringify({ format: 1, commit, tree, refs, hashes }), { flag: "wx", mode: 0o600 });
  console.log("FDE_BUSINESS_CHECKPOINT complete");
} else {
  initDirs();
  stage = "restore-manifest";
  const manifest = JSON.parse(fs.readFileSync(path.join(checkpoint, "checkpoint.json"), "utf8"));
  assert.equal(manifest.format, 1);
  assert.equal(manifest.commit, commit);
  assert.equal(manifest.tree, tree);
  assert.equal(manifest.refs.length, 1);
  const names = [dbName, markerName, configName, ...manifest.refs.map(attachmentName)];
  assert.deepEqual(Object.keys(manifest.hashes).sort(), [...names].sort());
  for (const name of names) {
    stage = name === dbName ? "restore-db" : name === markerName ? "restore-marker" :
      name === configName ? "restore-config" : "restore-attachment";
    const target = path.join(data, name);
    copyFile(path.join(checkpoint, name), target);
    assert.equal(digest(target), manifest.hashes[name], "Restore checksum mismatch");
  }
  stage = "restore-integrity";
  const db = new Database(env.DATABASE_PATH, { readonly: true, fileMustExist: true });
  try { assert.deepEqual(readAttachments(db), manifest.refs); } finally { db.close(); }
  console.log("FDE_BUSINESS_RESTORE verified");
  serve();
}
