import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { z } from "zod";
import { requireDiskCapacity } from "./diskCapacity";

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const fileSchema = z.object({
  sourceId: z.number().int().positive(), projectId: z.number().int().positive(), key: z.string(),
  bytes: z.number().int().positive().max(10 * 1024 ** 2), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const manifestSchema = z.object({
  version: z.literal(1), kind: z.enum(["daily", "pre-release"]), completedAt: z.string().datetime(),
  release: z.string().regex(/^[a-f0-9]{40}$/), node: z.string(),
  databaseSha256: z.string().regex(/^[a-f0-9]{64}$/), files: z.array(fileSchema).max(100_000),
}).strict();
type FileRecord = z.infer<typeof fileSchema>;
export type BackupManifest = z.infer<typeof manifestSchema>;

function safePath(filename: string) {
  if (!path.isAbsolute(filename)) throw Error("Recovery paths must be absolute");
  let current = path.resolve(filename);
  while (true) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw Error("Recovery paths cannot contain symlinks");
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(filename);
}
function openRegular(filename: string, maximum: number) {
  safePath(filename);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximum) { fs.closeSync(fd); throw Error("Unsafe recovery file"); }
  return { fd, stat };
}
function readRegular(filename: string, maximum: number) {
  const { fd, stat } = openRegular(filename, maximum);
  try {
    const data = fs.readFileSync(fd), after = fs.fstatSync(fd);
    if (data.length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw Error("Recovery file changed while reading");
    return data;
  } finally { fs.closeSync(fd); }
}
function databaseHash(filename: string) {
  const { fd, stat } = openRegular(filename, 1024 ** 3);
  try {
    const digest = createHash("sha256"), buffer = Buffer.alloc(1024 ** 2);
    let total = 0, length: number;
    while ((length = fs.readSync(fd, buffer)) > 0) { total += length; digest.update(buffer.subarray(0, length)); }
    const after = fs.fstatSync(fd);
    if (total !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw Error("Database changed while hashing");
    return digest.digest("hex");
  } finally { fs.closeSync(fd); }
}
function filePath(root: string, file: FileRecord) {
  if (!/^[1-9]\d*\/[A-Za-z0-9][A-Za-z0-9._-]*\.(pdf|docx|xlsx|xls|png|jpe?g|webp)$/.test(file.key)
      || !file.key.startsWith(`${file.projectId}/`)) throw Error("Unsafe or cross-project storage key");
  return safePath(path.join(root, file.key));
}
function inventory(db: Database.Database) {
  if (db.pragma("quick_check", { simple: true }) !== "ok" || (db.pragma("foreign_key_check") as unknown[]).length) throw Error("Database integrity failed");
  return db.prepare("SELECT id AS sourceId, project_id AS projectId, storage_key AS key, file_size AS bytes, file_sha256 AS sha256 FROM source_documents WHERE storage_key IS NOT NULL ORDER BY id").all().map(row => fileSchema.parse(row));
}
function snapshotInventory(filename: string) {
  safePath(filename);
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try { return inventory(db); } finally { db.close(); }
}
function checkedFile(root: string, file: FileRecord) {
  const data = readRegular(filePath(root, file), 10 * 1024 ** 2);
  if (data.length !== file.bytes || hash(data) !== file.sha256) throw Error("Project file hash or size mismatch");
  return data;
}
function durableWrite(filename: string, data: string | Uint8Array) {
  const fd = fs.openSync(filename, "wx", 0o600);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function verifyBackupBundle(bundle: string): BackupManifest {
  const manifest = manifestSchema.parse(JSON.parse(readRegular(path.join(bundle, "manifest.json"), 32 * 1024 ** 2).toString("utf8")));
  const database = path.join(bundle, "database.sqlite");
  if (databaseHash(database) !== manifest.databaseSha256) throw Error("Database backup hash mismatch");
  if (JSON.stringify(snapshotInventory(database)) !== JSON.stringify(manifest.files)) throw Error("Inventory does not match database snapshot");
  for (const file of manifest.files) checkedFile(path.join(bundle, "files"), file);
  return manifest;
}
export async function createBackupBundle(input: {
  sourceDatabase: string; sourceFiles: string; bundle: string; release: string; kind: BackupManifest["kind"];
}, capacityCheck = requireDiskCapacity) {
  for (const filename of [input.sourceDatabase, input.sourceFiles, input.bundle]) safePath(filename);
  if (!/^[a-f0-9]{40}$/.test(input.release)) throw Error("An exact release commit is required");
  const parent = path.dirname(input.bundle);
  // No overwrite, including failed or incomplete backups. Unique names retain failure evidence.
  if (fs.existsSync(input.bundle)) throw Error("Backup destination already exists");
  const source = new Database(input.sourceDatabase, { readonly: true, fileMustExist: true });
  try {
    const filesBefore = inventory(source);
    const pages = Number(source.pragma("page_count", { simple: true }));
    const pageSize = Number(source.pragma("page_size", { simple: true }));
    capacityCheck(parent, pages * pageSize * 2 + filesBefore.reduce((n, f) => n + f.bytes, 0) + 64 * 1024 ** 2);
    fs.mkdirSync(input.bundle, { mode: 0o700 });
    const database = path.join(input.bundle, "database.sqlite");
    await source.backup(database); // SQLite online backup includes committed WAL pages.
    fs.chmodSync(database, 0o600);
    // The archive must open from a read-only mount without WAL sidecar creation.
    // Only normalize the private snapshot; never change the live source journal.
    const snapshot = new Database(database, { fileMustExist: true });
    try {
      snapshot.pragma("wal_checkpoint(TRUNCATE)");
      if (snapshot.pragma("journal_mode=DELETE", { simple: true }) !== "delete") throw Error("Backup journal normalization failed");
    } finally { snapshot.close(); }
    const files = snapshotInventory(database), root = path.join(input.bundle, "files");
    capacityCheck(parent, files.reduce((n, f) => n + f.bytes, 0) + 32 * 1024 ** 2);
    fs.mkdirSync(root, { mode: 0o700 });
    for (const file of files) {
      const bytes = checkedFile(input.sourceFiles, file), destination = filePath(root, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      durableWrite(destination, bytes);
    }
    const manifest = manifestSchema.parse({ version: 1, kind: input.kind, completedAt: new Date().toISOString(), release: input.release,
      node: process.version, databaseSha256: databaseHash(database), files });
    durableWrite(path.join(input.bundle, "manifest.json"), JSON.stringify(manifest, null, 2));
    verifyBackupBundle(input.bundle);
    // Only this marker makes a bundle count as successful for monitoring and retention.
    durableWrite(path.join(input.bundle, "success.json"), JSON.stringify({ completedAt: manifest.completedAt, databaseSha256: manifest.databaseSha256 }));
    return manifest;
  } finally { source.close(); }
}
export function restoreBackupBundle(bundle: string, destination: string, capacityCheck = requireDiskCapacity) {
  safePath(destination);
  const manifest = verifyBackupBundle(bundle);
  capacityCheck(path.dirname(destination), fs.statSync(path.join(bundle, "database.sqlite")).size
    + manifest.files.reduce((n, file) => n + file.bytes, 0) + 64 * 1024 ** 2);
  fs.mkdirSync(destination, { mode: 0o700 });
  const database = path.join(destination, "database.sqlite"), files = path.join(destination, "files");
  fs.copyFileSync(path.join(bundle, "database.sqlite"), database, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(database, 0o600);
  if (databaseHash(database) !== manifest.databaseSha256) throw Error("Database changed during restore");
  fs.mkdirSync(files, { mode: 0o700 });
  for (const file of manifest.files) {
    const target = filePath(files, file);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    durableWrite(target, checkedFile(path.join(bundle, "files"), file));
  }
  if (JSON.stringify(snapshotInventory(database)) !== JSON.stringify(manifest.files)) throw Error("Restored inventory mismatch");
  for (const file of manifest.files) checkedFile(files, file);
  durableWrite(path.join(destination, "recovery-complete.json"), JSON.stringify({ completedAt: new Date().toISOString(), databaseSha256: manifest.databaseSha256 }));
  return { database, files };
}
/** Suggestions only: never delete any backup, including incomplete backups. */
export function backupInventory(root: string) {
  safePath(root);
  const successful: Array<{ name: string; kind: BackupManifest["kind"]; completedAt: string }> = [];
  const incomplete: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^(daily|pre-release)-[A-Za-z0-9-]+$/.test(entry.name)) continue;
    try {
      const dir = path.join(root, entry.name);
      const marker = JSON.parse(readRegular(path.join(dir, "success.json"), 1024).toString("utf8"));
      const manifest = manifestSchema.parse(JSON.parse(readRegular(path.join(dir, "manifest.json"), 32 * 1024 ** 2).toString("utf8")));
      if (marker.completedAt !== manifest.completedAt || marker.databaseSha256 !== manifest.databaseSha256) throw Error("Incomplete backup");
      verifyBackupBundle(dir);
      successful.push({ name: entry.name, kind: manifest.kind, completedAt: manifest.completedAt });
    } catch { incomplete.push(entry.name); }
  }
  successful.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  const retained = new Set([
    ...successful.filter(v => v.kind === "daily").slice(0, 7),
    ...successful.filter(v => v.kind === "pre-release").slice(0, 2),
  ].map(v => v.name));
  return { lastSuccess: successful[0]?.completedAt ?? null, successful,
    protected: successful.filter(v => retained.has(v.name)).map(v => v.name),
    manualCleanupCandidates: successful.filter(v => !retained.has(v.name)).map(v => v.name), incomplete };
}
