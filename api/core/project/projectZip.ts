import { randomUUID } from "node:crypto";
import { open, statfs, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRPCError } from "@trpc/server";
import { zipEnd, zipEntryHeaders } from "../../lib/minizip";

export type PackageEntry = {
  path: string;
  size: number;
  read: () => Promise<Buffer>;
};

const zip32 = { files: 65534, bytes: 0xfffffffe };
const diskReserve = 1024 ** 3;
let reserved = 0;

export function packageBytes(entries: readonly PackageEntry[], limits = zip32) {
  if (entries.length > Math.min(limits.files, zip32.files))
    throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "导出文件过多，请分批选择模块" });
  const names = new Set<string>();
  let total = 22;
  for (const entry of entries) {
    const name = entry.path.normalize("NFC").toLowerCase();
    const length = Buffer.byteLength(entry.path);
    if (length > 65535 || names.has(name) || name.includes("\\") || name.includes(":") ||
        name.includes("\0") || name.split("/").some(part => !part || part === "." || part === ".."))
      throw new TRPCError({ code: "BAD_REQUEST", message: "资料包文件路径无效或重复" });
    names.add(name);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0)
      throw new TRPCError({ code: "CONFLICT", message: "无法核对文件大小，请刷新资料" });
    total += 76 + 2 * length + entry.size;
    if (total > Math.min(limits.bytes, zip32.bytes))
      throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "资料包超过大小限制，请分批选择模块" });
  }
  return total;
}

// Two active writers, one per account. Other requests wait without opening any files.
const active = new Set<number>();
const queue = new Set<() => void>();
export function acquireZipSlot(actorId: number, signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    function cancel() {
      queue.delete(start);
      reject(signal.reason);
    }
    function start() {
      if (active.has(actorId) || active.size >= 2) return;
      queue.delete(start);
      signal.removeEventListener("abort", cancel);
      active.add(actorId);
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        active.delete(actorId);
        for (const wake of queue) wake();
      });
    }
    signal.throwIfAborted();
    queue.add(start);
    signal.addEventListener("abort", cancel, { once: true });
    start();
  });
}

async function anonymousFile(directory: string) {
  const filename = join(directory, "fde-export-" + randomUUID());
  const file = await open(filename, "wx+", 0o600);
  try {
    // No named file contains project data. The OS reclaims the inode on exit.
    await unlink(filename);
    return file;
  } catch (error) {
    await file.close();
    await unlink(filename);
    throw error;
  }
}

async function writeArchive(file: FileHandle, entries: readonly PackageEntry[], signal: AbortSignal) {
  let offset = 0;
  const directory: Buffer[] = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    const data = await entry.read();
    signal.throwIfAborted();
    if (data.length !== entry.size)
      throw new TRPCError({ code: "CONFLICT", message: "文件大小发生变化，请重新导出" });
    const { local, nameBytes, central } = zipEntryHeaders(entry.path, data, data, offset);
    await file.writeFile(Buffer.concat([local, nameBytes]), { signal });
    await file.writeFile(data, { signal });
    offset += local.length + nameBytes.length + data.length;
    directory.push(central, nameBytes);
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  await file.writeFile(Buffer.concat([...directory, zipEnd(entries.length, size, offset)]), { signal });
  await file.sync();
}

export async function prepareZip(
  entries: readonly PackageEntry[],
  signal: AbortSignal,
  directory = tmpdir()
) {
  signal.throwIfAborted();
  const size = packageBytes(entries);
  const space = await statfs(directory);
  if (space.bavail * space.bsize - reserved - size < diskReserve)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "导出空间不足，请稍后重试" });
  reserved += size;
  try {
    const file = await anonymousFile(directory);
    try {
      await writeArchive(file, entries, signal);
      if ((await file.stat()).size !== size) throw Error("ZIP write incomplete");
      signal.throwIfAborted();
      return { file, size };
    } catch (error) {
      await file.close();
      throw error;
    }
  } finally {
    reserved -= size;
  }
}

// Pull one bounded block at a time. Cancel and socket abort must also close an idle stream.
export function streamZip(
  archive: Awaited<ReturnType<typeof prepareZip>>,
  signal: AbortSignal,
  verify: () => Promise<void>,
  finish: (outcome: "sent" | "cancelled" | "failed") => void
) {
  let offset = 0;
  let closing: Promise<void> | undefined;
  const close = (outcome: Parameters<typeof finish>[0]) => {
    signal.removeEventListener("abort", abort);
    closing ??= archive.file.close().finally(() => finish(outcome));
    return closing;
  };
  const abort = () => {
    void close("cancelled").catch(() => console.error("project_zip_close_failed"));
  };
  return new ReadableStream<Uint8Array>({
    start() {
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        signal.throwIfAborted();
        const block = Buffer.allocUnsafe(Math.min(1024 * 1024, archive.size - offset));
        const { bytesRead } = await archive.file.read(block, 0, block.length, offset);
        if (!bytesRead) throw Error("ZIP truncated");
        await verify();
        signal.throwIfAborted();
        if (closing) return;
        offset += bytesRead;
        controller.enqueue(block.subarray(0, bytesRead));
        if (offset === archive.size) {
          await close("sent");
          controller.close();
        }
      } catch {
        await close(signal.aborted ? "cancelled" : "failed");
        controller.error(new Error("资料包传输中断，请刷新后重新导出"));
      }
    },
    cancel: () => close("cancelled"),
  });
}
