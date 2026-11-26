import { describe, expect, it } from "vitest";
import { readAuthCookie, serializeAuthCookie, serializeLogoutCookie, AUTH_COOKIE } from "./authCookie";

const req = { url: "http://localhost:3000/api/trpc", headers: new Headers() };

describe("HttpOnly 登录 Cookie", () => {
  it("登录 Cookie 带 HttpOnly/SameSite，http 下不带 Secure", () => {
    const cookie = serializeAuthCookie("tok-123", req);
    expect(cookie).toContain(`${AUTH_COOKIE}=tok-123`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure");
  });

  it("https 或反向代理 x-forwarded-proto=https 时追加 Secure", () => {
    expect(serializeAuthCookie("tok-123", { url: "https://example.com/x", headers: new Headers() })).toContain("Secure");
    expect(serializeAuthCookie("tok-123", {
      url: "http://127.0.0.1/x",
      headers: new Headers({ "x-forwarded-proto": "https" }),
    })).toContain("Secure");
  });

  it("登出 Cookie 立即过期；读取可解析出 token", () => {
    expect(serializeLogoutCookie(req)).toContain("Max-Age=0");
    expect(readAuthCookie({ headers: new Headers({ cookie: `${AUTH_COOKIE}=abc%2Fdef` }) })).toBe("abc/def");
    expect(readAuthCookie({ headers: new Headers() })).toBe("");
  });
});
