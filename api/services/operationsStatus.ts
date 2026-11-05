import fs from "node:fs";
import { X509Certificate } from "node:crypto";
import { backupInventory } from "./recoveryBundle";
import { checkDiskCapacity, readDiskCapacity } from "./diskCapacity";

export function operationsStatus(now = Date.now()) {
  let backup: { state: string; lastSuccess: string | null; incompleteCount: number } = { state: "not-configured", lastSuccess: null, incompleteCount: 0 };
  let disk: { state: string; availableBytes?: number; usedPercent?: number | null } = { state: "unavailable" };
  let certificate: { state: string; expiresAt: string | null } = { state: "not-configured", expiresAt: null };
  try {
    const capacity = checkDiskCapacity(readDiskCapacity(process.env.FDE_DATA_ROOT || process.cwd()));
    disk = { state: capacity.allowed ? "ok" : "insufficient", availableBytes: capacity.availableBytes, usedPercent: capacity.usedPercent };
  } catch { /* No paths or low-level exceptions in responses. */ }
  if (process.env.FDE_BACKUP_ROOT) {
    try {
      const inventory = backupInventory(process.env.FDE_BACKUP_ROOT);
      const age = inventory.lastSuccess ? now - Date.parse(inventory.lastSuccess) : Infinity;
      backup = { state: age >= 0 && age <= 26 * 3600_000 ? "ok" : "overdue", lastSuccess: inventory.lastSuccess, incompleteCount: inventory.incomplete.length };
    } catch { backup.state = "unavailable"; }
  }
  if (process.env.FDE_PUBLIC_CERTIFICATE) {
    try {
      const cert = new X509Certificate(fs.readFileSync(process.env.FDE_PUBLIC_CERTIFICATE));
      const expiry = Date.parse(cert.validTo);
      certificate = { state: expiry - now >= 48 * 3600_000 ? "ok" : "expiring", expiresAt: new Date(expiry).toISOString() };
    } catch { certificate.state = "unavailable"; }
  }
  return { backup, disk, certificate };
}
