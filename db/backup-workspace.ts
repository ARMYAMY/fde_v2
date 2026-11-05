import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { backupInventory, createBackupBundle, restoreBackupBundle, verifyBackupBundle } from "../api/services/recoveryBundle";
import { requireDiskCapacity } from "../api/services/diskCapacity";

// Dedicated command: never imports dotenv, application keys, workers or production routers.
async function main() {
  const [command, first, second] = process.argv.slice(2);
  if (command === "preflight") return requireDiskCapacity(first, Number(second || 0));
  if (command === "verify") return { ok: true, manifest: verifyBackupBundle(first) };
  if (command === "restore") {
    requireDiskCapacity(path.dirname(second));
    return restoreBackupBundle(first, second);
  }
  const root = process.env.FDE_BACKUP_ROOT;
  if (!root || !path.isAbsolute(root)) throw Error("FDE_BACKUP_ROOT is required");
  if (command === "inventory") return backupInventory(root);
  if (command !== "daily" && command !== "pre-release") throw Error("Expected daily, pre-release, inventory, preflight, verify or restore");
  const sourceDatabase = process.env.DATABASE_PATH, sourceFiles = process.env.PROJECT_FILE_ROOT;
  if (!sourceDatabase || !sourceFiles) throw Error("Database and attachment locations are required");
  const releaseFile = process.env.FDE_RELEASE_MANIFEST;
  if (!releaseFile) throw Error("FDE_RELEASE_MANIFEST is required");
  const release = JSON.parse(fs.readFileSync(releaseFile, "utf8")).commit;
  const name = `${command}-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  const manifest = await createBackupBundle({ sourceDatabase, sourceFiles, bundle: path.join(root, name), release, kind: command });
  return { ok: true, name, completedAt: manifest.completedAt, fileCount: manifest.files.length };
}
main().then(result => console.log(JSON.stringify(result))).catch(() => {
  // A filesystem error can contain confidential paths; failure is explicit without dumping them.
  console.error("FDE_BACKUP_FAILED: no successful backup was recorded; inspect paths, disk capacity, database and file checksums");
  process.exitCode = 1;
});
