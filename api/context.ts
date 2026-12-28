import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import { getDb } from "./queries/connection";
import { users } from "@db/schema";
import { eq } from "drizzle-orm";
import { sourceAddress } from "./services/passwordAttempts";
import { verifyAccessToken } from "./services/authToken";
import { readAuthCookie } from "./services/authCookie";

export type SessionUser = {
  id: number;
  username: string;
  displayName: string | null;
  realName?: string | null;
  source?: string | null;
  role: string;
  passwordChangeOnly?: boolean;
};

export type TrpcContext = {
  req: Request;
  resHeaders: Headers;
  clientAddress?: string;
  user: SessionUser | null;
};

export async function getSessionUserFromRequest(req: Request, allowPasswordChange = false): Promise<SessionUser | null> {
  const auth = req.headers.get("authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  // 浏览器登录态优先走 HttpOnly Cookie；Authorization 仅保留给 API/PAT 客户端。
  const tokenValue = match ? match[1] : readAuthCookie(req);
  if (!tokenValue) return null;
  try {
    const token = await verifyAccessToken(tokenValue, allowPasswordChange);
    if (!token) return null;
    const rows = await getDb().select().from(users).where(eq(users.id, token.userId)).limit(1);
    const u = rows[0];
    if (!u || u.status !== "approved" || u.tokenVersion !== token.tokenVersion ||
        (u.mustChangePassword && !token.passwordChangeOnly)) return null;
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      realName: u.realName,
      source: u.source,
      role: u.role,
      passwordChangeOnly: token.passwordChangeOnly,
    };
  } catch {
    return null;
  }
}

export async function createContext(
  opts: FetchCreateContextFnOptions,
  peer?: string,
): Promise<TrpcContext> {
  const base = { req: opts.req, resHeaders: opts.resHeaders, user: null as SessionUser | null };

  base.user = await getSessionUserFromRequest(opts.req, true);
  return { ...base, clientAddress: sourceAddress(peer, opts.req.headers.get("x-forwarded-for")) };
}
