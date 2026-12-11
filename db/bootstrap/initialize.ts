/** Explicit new-database tools. No dotenv, application connection, seed, worker or network imports. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { hashPasswordSync } from "../../api/core/security/passwords";
import { passwordProblem } from "../../contracts/passwordPolicy";
import { QUOTE_CONTRACT_STEP, quoteContractMigrations, RUNTIME_AUXILIARY_STEP, runtimeAuditMigrations } from "../managed-schema";

type Step = { id: string; file: string; sha256: string; kind: "schema" | "foundation" };
export type BootstrapManifest = {
  formatVersion: 1;
  baselineId: string;
  initialSource: string;
  schemaSha256: string;
  steps: Step[];
  upgradeOrigins?: Array<{ baselineId: string; manifestSha256: string; stepCount: number }>;
};
export type BootstrapBundle = {
  manifest: BootstrapManifest;
  manifestSha256: string;
  steps: Array<Step & { sql: string }>;
};
type Marker = { format: "fde-new-db-v1"; token: string; manifestSha256: string };

export class BootstrapRefused extends Error {
  constructor(readonly code: string) { super(code); }
}
function refuse(code: string): never { throw new BootstrapRefused(code); }
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const id = /^[a-z0-9][a-z0-9_-]{2,79}$/;

function statIfPresent(filename: string) {
  try { return fs.lstatSync(filename); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function regularFile(filename: string, maxBytes: number) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maxBytes)
    refuse("BOOTSTRAP_UNSAFE_FILE");
  return stat;
}

export function readBootstrapBundle(directory: string): BootstrapBundle {
  const manifestPath = path.join(directory, "manifest.json");
  regularFile(manifestPath, 64_000);
  const bytes = fs.readFileSync(manifestPath);
  let manifest: BootstrapManifest;
  try { manifest = JSON.parse(bytes.toString("utf8")) as BootstrapManifest; }
  catch { return refuse("BOOTSTRAP_INVALID_MANIFEST"); }
  if (!manifest || typeof manifest !== "object" || manifest.formatVersion !== 1 ||
      typeof manifest.baselineId !== "string" || !id.test(manifest.baselineId) ||
      typeof manifest.initialSource !== "string" || !/^[a-f0-9]{40}$/.test(manifest.initialSource) ||
      typeof manifest.schemaSha256 !== "string" || !hex.test(manifest.schemaSha256) ||
      !Array.isArray(manifest.steps) || manifest.steps.length < 1 || manifest.steps.length > 32)
    refuse("BOOTSTRAP_INVALID_MANIFEST");
  const ids = new Set<string>();
  if (manifest.upgradeOrigins !== undefined && (!Array.isArray(manifest.upgradeOrigins) ||
      manifest.upgradeOrigins.length > 32 || manifest.upgradeOrigins.some(origin => !origin ||
        typeof origin.baselineId !== "string" || !id.test(origin.baselineId) ||
        typeof origin.manifestSha256 !== "string" || !hex.test(origin.manifestSha256) ||
        !Number.isInteger(origin.stepCount) || origin.stepCount < 1 || origin.stepCount >= manifest.steps.length)))
    refuse("BOOTSTRAP_INVALID_MANIFEST");
  const steps = manifest.steps.map(step => {
    if (!step || typeof step !== "object" || typeof step.id !== "string" || !id.test(step.id) || ids.has(step.id) ||
        typeof step.file !== "string" || !/^[a-z0-9][a-z0-9_.-]*\.sql$/.test(step.file) ||
        typeof step.sha256 !== "string" || !hex.test(step.sha256) ||
        !["schema", "foundation"].includes(step.kind)) refuse("BOOTSTRAP_INVALID_STEP");
    ids.add(step.id);
    const filename = path.join(directory, step.file);
    regularFile(filename, 256_000);
    const content = fs.readFileSync(filename);
    if (sha256(content) !== step.sha256) refuse("BOOTSTRAP_SQL_CHECKSUM_MISMATCH");
    return { ...step, sql: content.toString("utf8") };
  });
  return { manifest, manifestSha256: sha256(bytes), steps };
}

function targetPaths(databasePath: string) {
  if (!databasePath || !path.isAbsolute(databasePath)) refuse("BOOTSTRAP_ABSOLUTE_PATH_REQUIRED");
  if (databasePath !== path.resolve(databasePath)) refuse("BOOTSTRAP_NONCANONICAL_PATH");
  const parent = path.dirname(databasePath);
  let cursor = parent;
  while (true) {
    const stat = fs.lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) refuse("BOOTSTRAP_REDIRECTED_PARENT");
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  // Run in a private, operator-owned directory, with the application stopped.
  // This is not an OS sandbox against a malicious writer with the same privileges.
  if (process.platform !== "win32" && (fs.statSync(parent).mode & 0o022) !== 0)
    refuse("BOOTSTRAP_PARENT_NOT_PRIVATE");
  const markerPath = `${databasePath}.fde-bootstrap.json`;
  for (const filename of [databasePath, markerPath]) {
    const stat = statIfPresent(filename);
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1))
      refuse("BOOTSTRAP_REDIRECTED_TARGET");
  }
  return { markerPath };
}

export function structureFingerprint(db: Database.Database) {
  const objects = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL
    ORDER BY type, name`).all();
  return sha256(JSON.stringify(objects));
}

function integrity(db: Database.Database) {
  if (db.pragma("quick_check", { simple: true }) !== "ok") refuse("BOOTSTRAP_INTEGRITY_FAILED");
  if ((db.pragma("foreign_key_check") as unknown[]).length) refuse("BOOTSTRAP_FOREIGN_KEY_FAILED");
}

function readMarker(markerPath: string, bundle: BootstrapBundle): Marker {
  if (!statIfPresent(markerPath)) refuse("BOOTSTRAP_UNKNOWN_EXISTING_DATABASE");
  const stat = regularFile(markerPath, 4_096);
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) refuse("BOOTSTRAP_MARKER_PERMISSIONS");
  let marker: Marker;
  try { marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Marker; }
  catch { return refuse("BOOTSTRAP_INVALID_MARKER"); }
  if (!marker || typeof marker !== "object" || marker.format !== "fde-new-db-v1" ||
      typeof marker.token !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(marker.token) ||
      (marker.manifestSha256 !== bundle.manifestSha256 &&
        !bundle.manifest.upgradeOrigins?.some(origin => origin.manifestSha256 === marker.manifestSha256)))
    refuse("BOOTSTRAP_MARKER_MISMATCH");
  return marker;
}

export function verifyDatabase(databasePath: string, bundle: BootstrapBundle) {
  const { markerPath } = targetPaths(databasePath);
  if (!statIfPresent(databasePath)) refuse("BOOTSTRAP_DATABASE_MISSING");
  // Never open an unknown business database, including via a writable SQLite connection.
  const marker = readMarker(markerPath, bundle);
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    if (bundle.steps.some(step => step.id === QUOTE_CONTRACT_STEP)) {
      const identity = managedIdentity(db, marker, bundle);
      if (identity.appliedCount !== bundle.steps.length) refuse("BOOTSTRAP_UPGRADE_REQUIRED");
      const extraObjects = validateManagedStructure(db, bundle, identity.appliedCount, false);
      validateBusinessHistory(db, true);
      integrity(db);
      return { status: "verified" as const, baselineId: identity.baselineId,
        version: bundle.steps.at(-1)!.id, databasePath, extraObjects };
    }
    const hasState = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fde_bootstrap_state'").get();
    if (!hasState) refuse("BOOTSTRAP_INCOMPLETE_DATABASE");
    const state = db.prepare("SELECT * FROM fde_bootstrap_state WHERE id=1").get() as
      { token: string; manifest_sha256: string; baseline_id: string; structure_sha256: string } | undefined;
    if (!state || state.token !== marker.token || state.manifest_sha256 !== bundle.manifestSha256 ||
        state.baseline_id !== bundle.manifest.baselineId) refuse("BOOTSTRAP_STATE_MISMATCH");
    const applied = db.prepare("SELECT id, sha256 FROM fde_bootstrap_steps ORDER BY sequence").all() as
      Array<{ id: string; sha256: string }>;
    if (JSON.stringify(applied) !== JSON.stringify(bundle.steps.map(step => ({ id: step.id, sha256: step.sha256 }))))
      refuse("BOOTSTRAP_HISTORY_MISMATCH");
    if (structureFingerprint(db) !== state.structure_sha256) refuse("BOOTSTRAP_STRUCTURE_DRIFT");
    integrity(db);
    return { status: "verified" as const, baselineId: state.baseline_id, databasePath, extraObjects: [] as string[] };
  } finally { db.close(); }
}

type SchemaObject = { type: string; name: string; tbl_name: string; sql: string };
const managedTablesSql = `CREATE TABLE fde_bootstrap_steps (
  id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, sha256 TEXT NOT NULL,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch())
); CREATE TABLE fde_bootstrap_state (
  id INTEGER PRIMARY KEY CHECK (id=1), token TEXT NOT NULL, baseline_id TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL, structure_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);`;

function schemaObjects(db: Database.Database): SchemaObject[] {
  return db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name`).all() as SchemaObject[];
}

// Preserve quoted literals/identifiers and CHECK predicates. Ignore formatting,
// not columns, constraints, index order, collation, expressions or predicates.
function canonicalSql(sql: string) {
  return (sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[a-zA-Z_][a-zA-Z_0-9]*|[^\s]/g) ?? [])
    .filter(token => !token.startsWith("--") && !token.startsWith("/*"))
    .map(token => ["'", '"', "`", "["].includes(token[0]) ? token : token.toLowerCase())
    .join(" ");
}

function referenceObjects(bundle: BootstrapBundle, count: number) {
  const reference = new Database(":memory:");
  try {
    reference.exec(managedTablesSql);
    for (const step of bundle.steps.slice(0, count)) reference.exec(step.sql);
    return schemaObjects(reference);
  } finally { reference.close(); }
}

function managedIdentity(db: Database.Database, marker: Marker, bundle: BootstrapBundle) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fde_bootstrap_state'").get())
    refuse("BOOTSTRAP_INCOMPLETE_DATABASE");
  const state = db.prepare("SELECT token,manifest_sha256,baseline_id FROM fde_bootstrap_state WHERE id=1").get() as
    { token: string; manifest_sha256: string; baseline_id: string } | undefined;
  const origin = marker.manifestSha256 === bundle.manifestSha256
    ? { baselineId: bundle.manifest.baselineId, stepCount: bundle.steps.length }
    : bundle.manifest.upgradeOrigins?.find(item => item.manifestSha256 === marker.manifestSha256);
  if (!state || !origin || state.token !== marker.token || state.manifest_sha256 !== marker.manifestSha256 ||
      state.baseline_id !== origin.baselineId) refuse("BOOTSTRAP_STATE_MISMATCH");
  const applied = db.prepare("SELECT id,sequence,sha256 FROM fde_bootstrap_steps ORDER BY sequence").all() as
    Array<{ id: string; sequence: number; sha256: string }>;
  if (applied.length < origin.stepCount || applied.length > bundle.steps.length ||
      applied.some((row, index) => row.sequence !== index || row.id !== bundle.steps[index].id || row.sha256 !== bundle.steps[index].sha256))
    refuse("BOOTSTRAP_HISTORY_MISMATCH");
  // Initialization origins are explicitly registered. A current version is a
  // continuous known prefix, so subsequent append-only upgrades remain possible.
  return { appliedCount: applied.length, baselineId: state.baseline_id };
}

function validateManagedStructure(db: Database.Database, bundle: BootstrapBundle, count: number, upgrading: boolean) {
  const required = referenceObjects(bundle, count);
  const requiredNames = new Set(required.map(row => row.name));
  const permitted = new Map(referenceObjects(bundle, bundle.steps.length).map(row => [row.name, row]));
  const actual = new Map(schemaObjects(db).map(row => [row.name, row]));
  const same = (a: SchemaObject, b: SchemaObject) => a.type === b.type && a.tbl_name === b.tbl_name && canonicalSql(a.sql) === canonicalSql(b.sql);
  for (const row of required) {
    const present = actual.get(row.name);
    if (!present || !same(row, present)) refuse("BOOTSTRAP_STRUCTURE_MISMATCH");
  }
  const extras: string[] = [];
  for (const row of actual.values()) {
    // Existing tables were checked against their applied prefix above. A later
    // append-only ALTER must not require the future shape before it runs. Only
    // additional objects (e.g. legacy lazy tables) are admitted by final shape.
    if (requiredNames.has(row.name)) continue;
    const expected = permitted.get(row.name);
    if (expected) { if (!same(expected, row)) refuse("BOOTSTRAP_STRUCTURE_MISMATCH"); }
    else {
      // Unknown migration-time objects need investigation. Extra tables/indexes
      // after deployment are diagnostics, while unknown executable DDL is refused.
      if (upgrading || row.type === "trigger" || row.type === "view" ||
          (row.type === "index" && /^CREATE\s+UNIQUE\s+INDEX/i.test(row.sql))) refuse("BOOTSTRAP_STRUCTURE_MISMATCH");
      extras.push(row.name);
    }
  }
  return extras;
}

function validateBusinessHistory(db: Database.Database, complete: boolean) {
  const auditExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='openjiuwen_agent_calls'").get();
  // Do not falsely stamp the historical privacy cleanup or change audit rows as
  // part of a structural upgrade. Completed legacy startup already records it.
  if (auditExists && !db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get("20261118_openjiuwen_audit_metadata_v1"))
    refuse("BOOTSTRAP_RUNTIME_HISTORY_MISMATCH");
  if (db.prepare("SELECT 1 FROM fde_bootstrap_steps WHERE id=?").get(RUNTIME_AUXILIARY_STEP) &&
      runtimeAuditMigrations.some(id => !db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(id)))
    refuse("BOOTSTRAP_RUNTIME_HISTORY_MISMATCH");
  const names = new Set(schemaObjects(db).map(row => row.name));
  for (const [id, objects] of Object.entries(quoteContractMigrations)) {
    const recorded = db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(id);
    if ((recorded && objects.some(name => !names.has(name))) || (complete && !recorded))
      refuse("BOOTSTRAP_BUSINESS_HISTORY_MISMATCH");
  }
}

/** Explicit offline upgrade. The sidecar continues to identify the original
 * initialization; current version is the append-only SQL/receipt chain in SQLite. */
export function upgradeDatabase(databasePath: string, bundle: BootstrapBundle) {
  const { markerPath } = targetPaths(databasePath);
  if (!statIfPresent(databasePath)) refuse("BOOTSTRAP_DATABASE_MISSING");
  if (!bundle.steps.some(step => step.id === QUOTE_CONTRACT_STEP)) refuse("BOOTSTRAP_UPGRADE_UNSUPPORTED");
  const marker = readMarker(markerPath, bundle);
  // Read-only admission first: unknown/malformed sources are never opened writable.
  const source = new Database(databasePath, { readonly: true, fileMustExist: true });
  let appliedCount: number;
  let existingObjects: string[];
  let sourceBaselineId: string;
  try {
    const identity = managedIdentity(source, marker, bundle);
    appliedCount = identity.appliedCount;
    sourceBaselineId = identity.baselineId;
    const prior = new Set(referenceObjects(bundle, appliedCount).map(row => row.name));
    existingObjects = schemaObjects(source).filter(row => !prior.has(row.name)).map(row => row.name);
    validateManagedStructure(source, bundle, appliedCount, true);
    validateBusinessHistory(source, appliedCount === bundle.steps.length);
    integrity(source);
  } finally { source.close(); }
  if (appliedCount === bundle.steps.length) return verifyDatabase(databasePath, bundle);
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 1000");
    db.transaction(() => {
      const current = managedIdentity(db, readMarker(markerPath, bundle), bundle);
      validateManagedStructure(db, bundle, current.appliedCount, true);
      validateBusinessHistory(db, current.appliedCount === bundle.steps.length);
      for (let index = current.appliedCount; index < bundle.steps.length; index++) {
        const step = bundle.steps[index];
        db.exec(step.sql);
        db.prepare("INSERT INTO fde_bootstrap_steps(id,sequence,sha256) VALUES(?,?,?)").run(step.id, index, step.sha256);
      }
      validateManagedStructure(db, bundle, bundle.steps.length, true);
      validateBusinessHistory(db, true);
      integrity(db);
    }).immediate();
  } finally { db.close(); }
  verifyDatabase(databasePath, bundle);
  return { status: "upgraded" as const, databasePath, sourceBaselineId,
    version: bundle.steps.at(-1)!.id, existingObjects };
}

export function initializeDatabase(input: {
  databasePath: string;
  bundle: BootstrapBundle;
  adminUsername?: string;
  adminPassword?: string;
}) {
  const { databasePath, bundle } = input;
  const { markerPath } = targetPaths(databasePath);
  if (statIfPresent(databasePath)) return verifyDatabase(databasePath, bundle);
  if (statIfPresent(markerPath)) refuse("BOOTSTRAP_INCOMPLETE_RESERVATION");
  if (!input.adminUsername || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}$/.test(input.adminUsername))
    refuse("BOOTSTRAP_ADMIN_NAME_REQUIRED");
  if (!input.adminPassword || passwordProblem(input.adminPassword)) refuse("BOOTSTRAP_ADMIN_PASSWORD_POLICY");
  const passwordHash = hashPasswordSync(input.adminPassword);
  const token = randomUUID();
  // Exclusive reservation serializes first-time initializers. Partial files are retained, never deleted.
  fs.writeFileSync(markerPath, JSON.stringify({ format: "fde-new-db-v1", token,
    manifestSha256: bundle.manifestSha256 } satisfies Marker), { flag: "wx", mode: 0o600 });
  fs.closeSync(fs.openSync(databasePath, "wx", 0o600));
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.transaction(() => {
      if ((db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all()).length)
        refuse("BOOTSTRAP_DATABASE_NOT_EMPTY");
      db.exec(`CREATE TABLE fde_bootstrap_steps (
        id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, sha256 TEXT NOT NULL,
        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      ); CREATE TABLE fde_bootstrap_state (
        id INTEGER PRIMARY KEY CHECK (id=1), token TEXT NOT NULL, baseline_id TEXT NOT NULL,
        manifest_sha256 TEXT NOT NULL, structure_sha256 TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );`);
      bundle.steps.forEach((step, index) => {
        db.exec(step.sql);
        db.prepare("INSERT INTO fde_bootstrap_steps(id,sequence,sha256) VALUES(?,?,?)")
          .run(step.id, index, step.sha256);
      });
      const now = Math.floor(Date.now() / 1000);
      db.prepare(`INSERT INTO users(username,password_hash,role,status,source,must_change_password,
        token_version,created_at,updated_at) VALUES(?,?,'admin','approved','local',1,0,?,?)`)
        .run(input.adminUsername, passwordHash, now, now);
      integrity(db);
      db.prepare(`INSERT INTO fde_bootstrap_state(id,token,baseline_id,manifest_sha256,structure_sha256)
        VALUES(1,?,?,?,?)`).run(token, bundle.manifest.baselineId, bundle.manifestSha256, structureFingerprint(db));
    }).immediate();
  } finally { db.close(); }
  verifyDatabase(databasePath, bundle);
  return { status: "initialized" as const, baselineId: bundle.manifest.baselineId, databasePath };
}
