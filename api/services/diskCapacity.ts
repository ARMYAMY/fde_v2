import fs from "node:fs";

export const MIN_FREE_BYTES = 4 * 1024 ** 3;
export type DiskCapacity = { totalBytes: number; freeBytes: number; availableBytes: number };
export function readDiskCapacity(directory: string): DiskCapacity {
  const s = fs.statfsSync(directory);
  return { totalBytes: s.blocks * s.bsize, freeBytes: s.bfree * s.bsize, availableBytes: s.bavail * s.bsize };
}
/** Account for the operation's writes, not just free space before it starts. */
export function checkDiskCapacity(disk: DiskCapacity, requiredBytes = 0) {
  const valid = Object.values(disk).every(n => Number.isSafeInteger(n) && n >= 0)
    && disk.totalBytes > 0 && disk.availableBytes <= disk.freeBytes && disk.freeBytes <= disk.totalBytes
    && Number.isSafeInteger(requiredBytes) && requiredBytes >= 0;
  const availableAfter = disk.availableBytes - requiredBytes;
  const usedAfter = disk.totalBytes - disk.freeBytes + requiredBytes;
  return {
    allowed: valid && availableAfter >= MIN_FREE_BYTES && usedAfter / disk.totalBytes <= 0.8,
    availableBytes: disk.availableBytes,
    requiredBytes,
    minimumFreeBytes: MIN_FREE_BYTES,
    usedPercent: valid ? Math.round((disk.totalBytes - disk.freeBytes) / disk.totalBytes * 1000) / 10 : null,
  };
}
export function requireDiskCapacity(directory: string, requiredBytes = 0) {
  const result = checkDiskCapacity(readDiskCapacity(directory), requiredBytes);
  if (!result.allowed) throw new Error("Insufficient disk capacity: require at least 4 GiB free and at most 80% used after this operation");
  return result;
}
