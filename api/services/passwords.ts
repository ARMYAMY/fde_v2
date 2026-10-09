import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";

const LEGACY_SALT = "ai-fde-salt-2026";

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(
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
