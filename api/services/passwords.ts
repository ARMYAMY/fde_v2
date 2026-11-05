import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const LEGACY_SALT = "ai-fde-salt-2026";

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
  });
}

/** Keep the existing wire format; expensive work runs outside the event loop. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = (await derive(password, salt)).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export async function verifyPassword(
  password: string,
  stored: string
): Promise<{ ok: boolean; needUpgrade: boolean }> {
  if (stored.startsWith("scrypt:")) {
    const match = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/i.exec(stored);
    if (!match) return { ok: false, needUpgrade: false };
    const candidate = await derive(password, match[1]);
    const target = Buffer.from(match[2], "hex");
    const ok = candidate.length === target.length && timingSafeEqual(candidate, target);
    return { ok, needUpgrade: false };
  }
  if (!/^[a-f0-9]{64}$/i.test(stored)) return { ok: false, needUpgrade: false };
  const legacy = createHash("sha256").update(password + LEGACY_SALT).digest();
  const ok = timingSafeEqual(legacy, Buffer.from(stored, "hex"));
  return { ok, needUpgrade: ok };
}
