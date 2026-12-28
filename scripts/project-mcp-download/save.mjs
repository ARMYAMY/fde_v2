import { createHash, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

// Standalone Node helper. The fixture tests compare this list and limit with libraryUpload.ts.
const extensions = new Set([
  "pdf", "docx", "doc", "md", "txt", "pptx", "ppt", "xlsx", "xls",
  "html", "png", "jpg", "jpeg", "webp", "mp3", "zip",
]);
export const maxBytes = 50 * 1024 ** 2;
const componentSize = process.platform === "win32" ? name => name.length : Buffer.byteLength;
const deviceName = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;

export function validFileName(name) {
  if (typeof name !== "string" || !name || componentSize(name) > 255 ||
      /[<>:"/\\|?*\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(name) ||
      deviceName.test(name.trimStart())) return false;
  const dot = name.lastIndexOf(".");
  return dot > 0 && /[^. ]/.test(name.slice(0, dot)) &&
    extensions.has(name.slice(dot + 1).toLowerCase());
}

class SaveError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function checkActive(signal) {
  if (signal.aborted) throw new SaveError("CANCELLED");
}

function sameFile(a, b) {
  return a && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

async function directoryIdentity(directory, expected) {
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory() || (expected && !sameFile(expected, info)) ||
      relative(directory, await realpath(directory)) !== "") throw new SaveError("SAVE_FAILED");
  return info;
}

async function* download(body) {
  try {
    yield* body;
  } catch {
    throw new SaveError("INTERRUPTED");
  }
}

async function writeOriginal(handle, body, grant, signal) {
  let size = 0;
  const hash = createHash("sha256");
  for await (const chunk of download(body)) {
    checkActive(signal);
    if (!(chunk instanceof Uint8Array) || size + chunk.length > grant.fileSize)
      throw new SaveError("INTEGRITY");
    hash.update(chunk);
    let offset = 0;
    while (offset < chunk.length) {
      checkActive(signal);
      const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, size);
      if (!bytesWritten) throw new SaveError("SAVE_FAILED");
      offset += bytesWritten;
      size += bytesWritten;
    }
  }
  if (size !== grant.fileSize || hash.digest("hex") !== grant.sha256)
    throw new SaveError("INTEGRITY");
  await handle.sync();
}

// Read back through the original handle, including after a potentially long user prompt.
async function verifyTemporary(handle, grant, signal) {
  const before = await handle.stat({ bigint: true });
  if (before.size !== BigInt(grant.fileSize) || before.nlink !== 1n)
    throw new SaveError("INTEGRITY");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  while (position < grant.fileSize) {
    checkActive(signal);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (!bytesRead) throw new SaveError("INTEGRITY");
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  if (position !== grant.fileSize || hash.digest("hex") !== grant.sha256)
    throw new SaveError("INTEGRITY");
  return before;
}

function suggestName(original, number) {
  const dot = original.lastIndexOf(".");
  const suffix = " (" + number + ")" + original.slice(dot);
  const stem = [...original.slice(0, dot)];
  while (componentSize(stem.join("") + suffix) > 255) stem.pop();
  return stem.join("") + suffix;
}

async function publish(folder, temp, handle, grant, signal, onConflict) {
  let fileName = grant.fileName;
  for (let number = 2; ; number++) {
    checkActive(signal);
    const verified = await verifyTemporary(handle, grant, signal);
    await directoryIdentity(folder.path, folder.info);
    const current = await lstat(temp, { bigint: true });
    if (!sameFile(verified, current) || current.size !== verified.size ||
        current.ctimeNs !== verified.ctimeNs || current.mtimeNs !== verified.mtimeNs)
      throw new SaveError("INTEGRITY");
    checkActive(signal);
    const target = join(folder.path, fileName);
    try {
      // Atomic no-replace, even if a competing save wins during confirmation.
      // Fail closed on file systems without hard links. Never fall back to rename.
      await link(temp, target);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const suggestedName = suggestName(grant.fileName, number);
      const choice = await onConflict({ fileName, suggestedName }, signal);
      if (choice !== "rename") throw new SaveError("CANCELLED");
      fileName = suggestedName;
      continue;
    }
    const saved = await lstat(target, { bigint: true });
    if (!sameFile(verified, saved) || saved.size !== verified.size ||
        saved.mtimeNs !== verified.mtimeNs) throw new SaveError("INTEGRITY");
    return { fileName, fileSize: grant.fileSize, sha256: grant.sha256 };
  }
}

// Only this local caller chooses the directory. Never take it from the remote metadata.
export async function saveOriginal({ directory, grant: source, body, signal, onConflict }) {
  let handle, temp, folder, original;
  try {
    checkActive(signal);
    const { fileName, fileSize, sha256 } = source;
    const grant = { fileName, fileSize, sha256 };
    if (!isAbsolute(directory) || /^[/\\]{2}/.test(directory) || directory.split(/[/\\]/).includes("..") ||
        !validFileName(grant.fileName))
      throw new SaveError("SAVE_FAILED");
    if (!Number.isSafeInteger(grant.fileSize) || grant.fileSize < 1 || grant.fileSize > maxBytes ||
        typeof grant.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(grant.sha256))
      throw new SaveError("INTEGRITY");
    const path = resolve(directory);
    folder = { path, info: await directoryIdentity(path) };
    temp = join(path, ".fde-" + randomUUID() + ".part");
    handle = await open(temp, "wx+", 0o600);
    original = await handle.stat({ bigint: true });
    await directoryIdentity(folder.path, folder.info);
    if (!sameFile(original, await lstat(temp, { bigint: true }))) throw new SaveError("SAVE_FAILED");
    await writeOriginal(handle, body, grant, signal);
    return await publish(folder, temp, handle, grant, signal, onConflict);
  } catch (error) {
    checkActive(signal);
    if (error instanceof SaveError) throw error;
    // Neither an OS error (paths) nor a network exception is safe as tool output.
    throw new SaveError("SAVE_FAILED");
  } finally {
    if (handle) {
      try {
        await handle.close();
        await directoryIdentity(folder.path, folder.info);
        if (!sameFile(original, await lstat(temp, { bigint: true })))
          throw new SaveError("CLEANUP_FAILED");
        await unlink(temp);
      } catch {
        // Never delete a replacement file, and never report a cleanup fault as success.
        throw new SaveError("CLEANUP_FAILED");
      }
    }
  }
}
