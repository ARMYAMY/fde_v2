import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupInventory, createBackupBundle, restoreBackupBundle, verifyBackupBundle } from "../../api/services/recoveryBundle";
import { checkDiskCapacity, MIN_FREE_BYTES } from "../../api/services/diskCapacity";
import { operationsStatus } from "../../api/services/operationsStatus";

const connections = new Set<Database.Database>();
const sufficientCapacity = () => checkDiskCapacity({ totalBytes: 32 * 1024 ** 3, freeBytes: 16 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 });
afterEach(() => { for (const db of connections) db.close(); connections.clear(); vi.unstubAllEnvs(); });
function fixture() {
  const root = path.join(process.env.FDE_TEST_ROOT!, `ops-${randomUUID()}`);
  fs.mkdirSync(root);
  const sourceDatabase = path.join(root, "source.sqlite"), sourceFiles = path.join(root, "files"), backups = path.join(root, "backups");
  fs.mkdirSync(sourceFiles); fs.mkdirSync(backups); fs.mkdirSync(path.join(sourceFiles, "1"));
  const sqlite = new Database(sourceDatabase); connections.add(sqlite);
  sqlite.pragma("journal_mode=WAL"); sqlite.pragma("wal_autocheckpoint=0");
  sqlite.exec("CREATE TABLE source_documents(id INTEGER PRIMARY KEY, project_id INTEGER, storage_key TEXT, file_size INTEGER, file_sha256 TEXT); CREATE TABLE notes(text TEXT)");
  const bytes = Buffer.from("synthetic-attachment"), key = "1/synthetic.png";
  fs.writeFileSync(path.join(sourceFiles, key), bytes, { flag: "wx" });
  sqlite.prepare("INSERT INTO source_documents VALUES(1,1,?,?,?)").run(key, bytes.length, createHash("sha256").update(bytes).digest("hex"));
  sqlite.prepare("INSERT INTO notes VALUES(?)").run("committed WAL data");
  const make = (name = `daily-${randomUUID()}`, kind: "daily" | "pre-release" = "daily") => {
    const bundle = path.join(backups, name);
    return { bundle, run: () => createBackupBundle({ sourceDatabase, sourceFiles, bundle, kind, release: "a".repeat(40) }, () => checkDiskCapacity({ totalBytes: 32 * 1024 ** 3, freeBytes: 16 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 })) };
  };
  return { root, sourceDatabase, sourceFiles, backups, sqlite, bytes, key, make };
}
describe("production backup implementation with synthetic SQLite and attachments", () => {
  it("restores committed WAL and exact attachments and refuses overwrite", async () => {
    const f = fixture(), b = f.make();
    expect(fs.statSync(`${f.sourceDatabase}-wal`).size).toBeGreaterThan(0);
    await b.run(); expect(verifyBackupBundle(b.bundle).files).toHaveLength(1);
    const archiveDb = new Database(path.join(b.bundle, "database.sqlite"), { readonly: true });
    try { expect(archiveDb.pragma("journal_mode", { simple: true })).toBe("delete"); } finally { archiveDb.close(); }
    expect(f.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    const restored = restoreBackupBundle(b.bundle, path.join(f.root, "restore"), sufficientCapacity);
    const db = new Database(restored.database); connections.add(db);
    expect(db.prepare("SELECT text FROM notes").get()).toEqual({ text: "committed WAL data" });
    expect(fs.readFileSync(path.join(restored.files, f.key))).toEqual(f.bytes);
    await expect(b.run()).rejects.toThrow("already exists");
    expect(() => restoreBackupBundle(b.bundle, path.join(f.root, "restore"), sufficientCapacity)).toThrow();
  });
  it.each(["missing", "corrupt"])("does not advance last success for %s attachments", async damage => {
    const f = fixture(), good = f.make(); await good.run();
    const before = backupInventory(f.backups).lastSuccess;
    // No deletion is needed to simulate a missing immutable attachment.
    if (damage === "missing") f.sqlite.exec("UPDATE source_documents SET storage_key='1/absent.png'");
    else fs.writeFileSync(path.join(f.sourceFiles, f.key), "corrupted");
    const bad = f.make(); await expect(bad.run()).rejects.toThrow();
    expect(fs.existsSync(path.join(bad.bundle, "success.json"))).toBe(false);
    expect(backupInventory(f.backups)).toMatchObject({ lastSuccess: before, incomplete: [path.basename(bad.bundle)] });
  });
  it("fails before writing when capacity is insufficient", async () => {
    const f = fixture(), bundle = path.join(f.backups, "daily-low-space");
    await expect(createBackupBundle({ sourceDatabase: f.sourceDatabase, sourceFiles: f.sourceFiles, bundle, kind: "daily", release: "b".repeat(40) }, () => { throw Error("space refused"); })).rejects.toThrow("space refused");
    expect(fs.existsSync(bundle)).toBe(false);
  });
  it("retains seven daily and two release backups and produces suggestions without deleting", async () => {
    const f = fixture();
    for (let i = 0; i < 9; i++) await f.make(`daily-${i}`).run();
    for (let i = 0; i < 3; i++) await f.make(`pre-release-${i}`, "pre-release").run();
    const inventory = backupInventory(f.backups);
    expect(inventory.protected).toHaveLength(9); expect(inventory.manualCleanupCandidates).toHaveLength(3);
    expect(inventory.manualCleanupCandidates.every(n => !inventory.protected.includes(n))).toBe(true);
    expect(fs.readdirSync(f.backups)).toHaveLength(12);
  });
  it("verifies DB and file hashes before creating a restore destination", async () => {
    const f = fixture(), b = f.make(); await b.run();
    fs.writeFileSync(path.join(b.bundle, "files", f.key), "damaged");
    const target = path.join(f.root, "restore-damaged");
    expect(() => restoreBackupBundle(b.bundle, target)).toThrow(/hash|size/);
    expect(fs.existsSync(target)).toBe(false);
    expect(backupInventory(f.backups).lastSuccess).toBe(null);
  });
  it("reserves restore bytes before creating the destination", async () => {
    const f = fixture(), b = f.make(); await b.run();
    const target = path.join(f.root, "low-space-restore");
    const check = vi.fn((_directory: string, requiredBytes = 0) => { expect(requiredBytes).toBeGreaterThan(f.bytes.length); throw Error("space refused"); });
    expect(() => restoreBackupBundle(b.bundle, target, check)).toThrow("space refused");
    expect(check).toHaveBeenCalledOnce(); expect(fs.existsSync(target)).toBe(false);
  });
  it.each(["../escape.png", "2/wrong-project.png"])("rejects unsafe snapshot attachment %s", async key => {
    const f = fixture(); f.sqlite.prepare("UPDATE source_documents SET storage_key=?").run(key);
    const b = f.make(); await expect(b.run()).rejects.toThrow("Unsafe or cross-project");
    expect(fs.existsSync(path.join(b.bundle, "success.json"))).toBe(false);
  });
  it("shows overdue backups after 26h without exposing paths or keys", async () => {
    const f = fixture(), b = f.make(); const result = await b.run();
    vi.stubEnv("FDE_BACKUP_ROOT", f.backups); vi.stubEnv("FDE_DATA_ROOT", f.root);
    vi.stubEnv("FDE_PUBLIC_CERTIFICATE", path.join(f.root, "missing-public-cert"));
    const now = Date.parse(result.completedAt);
    expect(operationsStatus(now).backup.state).toBe("ok");
    const expired = operationsStatus(now + 26 * 3600_000 + 1);
    expect(expired.backup.state).toBe("overdue"); expect(expired.certificate.state).toBe("unavailable");
    expect(JSON.stringify(expired)).not.toContain(f.root);
  });
  it("warns below 48h remaining on a synthetic public certificate", () => {
    const f = fixture(), certificate = path.join(f.root, "public.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=192.0.2.1",
      "-addext", "subjectAltName=IP:192.0.2.1", "-days", "6", "-keyout", path.join(f.root, "synthetic-key.pem"), "-out", certificate],
      { stdio: "ignore", timeout: 10_000, env: { PATH: "/usr/bin:/bin", HOME: f.root } });
    vi.stubEnv("FDE_PUBLIC_CERTIFICATE", certificate);
    const current = operationsStatus();
    expect(current.certificate.state).toBe("ok");
    const expiry = Date.parse(current.certificate.expiresAt!);
    expect(operationsStatus(expiry - 48 * 3600_000).certificate.state).toBe("ok");
    expect(operationsStatus(expiry - 48 * 3600_000 + 1).certificate.state).toBe("expiring");
    expect(operationsStatus(expiry + 1).certificate.state).toBe("expiring");
  });
});
describe("capacity boundaries", () => {
  it("checks both capacity gates and reserves the incoming write", () => {
    const totalBytes = 20 * 1024 ** 3;
    const d = { totalBytes, freeBytes: MIN_FREE_BYTES, availableBytes: MIN_FREE_BYTES };
    expect(checkDiskCapacity(d).allowed).toBe(true);
    expect(checkDiskCapacity(d, 1).allowed).toBe(false);
    expect(checkDiskCapacity({ totalBytes: 40 * 1024 ** 3, freeBytes: 5 * 1024 ** 3, availableBytes: 5 * 1024 ** 3 }).allowed).toBe(false);
    expect(checkDiskCapacity({ ...d, availableBytes: MIN_FREE_BYTES - 1 }).allowed).toBe(false);
    expect(checkDiskCapacity(d, -1).allowed).toBe(false);
  });
});
