import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const LEGACY_SALT = "ai-fde-salt-2026";

/** 同步版本保留用于启动脚本及单测固件；生产环境请求应使用异步版本以避免阻塞事件循环。 */
export function hashPasswordSync(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

/** 异步非阻塞密码哈希：通过 libuv 线程池执行 CPU 密集型 scrypt 计算。 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${hash.toString("hex")}`;
}

export function verifyPasswordSync(
  password: string,
  stored: string
): { ok: boolean; needUpgrade: boolean } {
  if (stored.startsWith("scrypt:")) {
    const [, salt, hash] = stored.split(":");
    if (!salt || !hash) return { ok: false, needUpgrade: false };
    const candidate = scryptSync(password, salt, 64);
    const target = Buffer.from(hash, "hex");
    const ok = candidate.length === target.length && timingSafeEqual(candidate, target);
    return { ok, needUpgrade: false };
  }
  const legacy = createHash("sha256").update(password + LEGACY_SALT).digest("hex");
  return { ok: legacy === stored, needUpgrade: legacy === stored };
}

/** 异步非阻塞密码校验：通过 libuv 线程池比对，解放主事件循环。 */
export async function verifyPassword(
  password: string,
  stored: string
): Promise<{ ok: boolean; needUpgrade: boolean }> {
  if (stored.startsWith("scrypt:")) {
    const [, salt, hash] = stored.split(":");
    if (!salt || !hash) return { ok: false, needUpgrade: false };
    const candidate = (await scryptAsync(password, salt, 64)) as Buffer;
    const target = Buffer.from(hash, "hex");
    const ok = candidate.length === target.length && timingSafeEqual(candidate, target);
    return { ok, needUpgrade: false };
  }
  const legacy = createHash("sha256").update(password + LEGACY_SALT).digest("hex");
  return { ok: legacy === stored, needUpgrade: legacy === stored };
}
