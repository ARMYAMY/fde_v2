import { isIP } from "node:net";

function normalize(value: string | undefined | null): string | null {
  if (!value || value.length > 64 || isIP(value) === 0) return null;
  if (value.startsWith("::ffff:") && isIP(value.slice(7)) === 4) return value.slice(7);
  // Canonicalize IPv6 so equivalent spellings cannot split rate-limit buckets.
  if (isIP(value) === 6) {
    try { return new URL(`http://[${value}]/`).hostname.slice(1, -1); }
    catch { return null; }
  }
  return value;
}

/** remoteAddress comes exclusively from the Node transport binding, never a header.
 * The local reverse proxy must overwrite X-Real-IP. X-Forwarded-For is ignored.
 */
export function trustedClientIp(remoteAddress: string | undefined, headers: Headers): string {
  const remote = normalize(remoteAddress);
  if (remote === "127.0.0.1" || remote === "::1") {
    return normalize(headers.get("x-real-ip")) ?? remote;
  }
  return remote ?? "unknown";
}
