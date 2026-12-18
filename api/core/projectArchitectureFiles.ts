import { constants } from "node:fs";
import { mkdir, lstat, open, realpath, statfs, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { architectureLimits } from "../../contracts/projectArchitecture";
import { env } from "../lib/env";

const formats: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
export function inspectArchitectureImage(file: File, bytes: Uint8Array) {
  const extension = path.extname(file.name).toLowerCase();
  const mimeType = formats[extension];
  if (!file.size || file.size > architectureLimits.fileBytes)
    throw Error("单张图片须大于0且不超过10MB");
  const starts = (...values: number[]) =>
    values.every((v, i) => bytes[i] === v);
  const valid =
    extension === ".png"
      ? starts(137, 80, 78, 71, 13, 10, 26, 10)
      : mimeType === "image/jpeg"
        ? starts(255, 216, 255)
        : extension === ".webp" &&
          starts(82, 73, 70, 70) &&
          String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  if (!mimeType || file.type !== mimeType || !valid)
    throw Error("仅支持内容、格式一致的 PNG、JPEG 和 WebP 图片");
  const name = Array.from(path.basename(file.name.replaceAll("\\", "/")))
    .filter(character => character.codePointAt(0)! >= 32)
    .join("");
  if (!name || Array.from(name).length > 255)
    throw Error("图片名称不能超过255字");
  return {
    extension,
    mimeType,
    name,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
async function rootDirectory() {
  const configured = path.resolve(
    env.projectFileRoot ||
      (env.isProduction
        ? "/root/fde-app-dev/project-files"
        : path.join(process.cwd(), "project-files"))
  );
  await mkdir(configured, { recursive: true });
  return realpath(configured);
}
async function safeFile(storageKey: string) {
  if (
    !/^(architecture|risk-images)\/[1-9]\d*\/[a-f0-9-]+\.(png|jpe?g|webp)$/.test(storageKey)
  )
    throw Error("无效的架构图片路径");
  const root = await rootDirectory();
  const parts = storageKey.split("/");
  let directory = root;
  for (const part of parts.slice(0, -1)) {
    directory = path.join(directory, part);
    await mkdir(directory, { recursive: true });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error("架构图片目录不安全");
  }
  return path.join(directory, parts.at(-1)!);
}
export async function storeArchitectureImage(
  projectId: number,
  extension: string,
  bytes: Uint8Array
) {
  const storageKey = `architecture/${projectId}/${randomUUID()}${extension}`;
  await storePrivateProjectImage(storageKey, bytes);
  return storageKey;
}
/** Caller persists this exact key before I/O so interrupted writes remain discoverable. */
export async function storePrivateProjectImage(storageKey: string, bytes: Uint8Array) {
  const root = await rootDirectory();
  const disk = await statfs(root);
  if (disk.bavail * disk.bsize - bytes.length < 1024 * 1024 * 1024)
    throw Error("可用磁盘低于1GB，已停止上传");
  // Only a successful exclusive open makes this upload responsible for cleanup.
  const file = await open(await safeFile(storageKey), "wx", 0o600);
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
  } catch (error) {
    await removeStagedArchitectureImage(storageKey);
    throw error;
  }
  return storageKey;
}
export async function loadArchitectureImage(row: {
  storageKey: string;
  size: number;
  sha256: string;
}) {
  const filename = await safeFile(row.storageKey);
  const info = await lstat(filename);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    info.size !== row.size
  )
    throw Error("图片文件缺失或完整性校验失败");
  const fd = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = await fd.readFile();
    if (
      bytes.length !== row.size ||
      createHash("sha256").update(bytes).digest("hex") !== row.sha256
    )
      throw Error("图片内容完整性校验失败");
    return bytes;
  } finally {
    await fd.close();
  }
}
/** Only called with one explicitly identified unreferenced file, never a directory scan. */
export async function removeStagedArchitectureImage(storageKey: string) {
  const filename = await safeFile(storageKey);
  try {
    const info = await lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
      throw Error("暂存图片路径不安全");
    await unlink(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
