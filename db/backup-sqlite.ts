/**
 * Create a consistent online SQLite backup and verify the resulting file.
 * The destination must not already exist; backups are never silently overwritten.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const sourcePath = path.resolve(process.env.SOURCE_DATABASE_PATH || "fde_training.db");
const backupInput = process.env.BACKUP_DATABASE_PATH;

if (!backupInput) throw new Error("BACKUP_DATABASE_PATH is required");
const backupPath = path.resolve(backupInput);
if (sourcePath === backupPath) throw new Error("backup destination must differ from source");
if (!fs.existsSync(sourcePath)) throw new Error("source database does not exist");
if (fs.existsSync(backupPath)) throw new Error("backup destination already exists");

fs.mkdirSync(path.dirname(backupPath), { recursive: true });
const source = new Database(sourcePath, { readonly: true, fileMustExist: true });

try {
  await source.backup(backupPath);
} finally {
  source.close();
}

const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
try {
  const quickCheck = backup.pragma("quick_check", { simple: true });
  if (quickCheck !== "ok") throw new Error(`backup quick_check failed: ${String(quickCheck)}`);
  const foreignKeyFailures = backup.pragma("foreign_key_check") as unknown[];
  if (foreignKeyFailures.length > 0) {
    throw new Error(`backup foreign_key_check failed: ${foreignKeyFailures.length} row(s)`);
  }
  const stat = fs.statSync(backupPath);
  console.log(
    JSON.stringify({
      status: "ok",
      sourcePath,
      backupPath,
      bytes: stat.size,
      quickCheck: "ok",
      foreignKeyFailures: 0,
      createdAt: new Date().toISOString(),
    })
  );
} finally {
  backup.close();
}

