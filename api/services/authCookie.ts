/** 登录态 Cookie 名：HttpOnly，前端不可读，避免 XSS 直接窃取长期 token。 */
export const AUTH_COOKIE = "ai_fde_token";
export const AUTH_COOKIE_MAX_AGE = 7 * 24 * 3600;

function isSecureRequest(req: { url: string; headers: Headers }) {
  try {
    const protocol = new URL(req.url).protocol;
    if (protocol === "https:") return true;
  } catch { /* ignore */ }
  return (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim() === "https";
}

export function serializeAuthCookie(token: string, req: { url: string; headers: Headers }) {
  const parts = [
    `${AUTH_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${AUTH_COOKIE_MAX_AGE}`,
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

export function serializeLogoutCookie(req: { url: string; headers: Headers }) {
  const parts = [`${AUTH_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

/** 从 Cookie 头读取登录 token（Authorization: Bearer 仍保留给 API/PAT 客户端）。 */
export function readAuthCookie(req: { headers: Headers }) {
  const header = req.headers.get("cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${AUTH_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : "";
}
