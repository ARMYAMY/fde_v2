import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import { getDb } from "./queries/connection";
import { users } from "@db/schema";
import { eq } from "drizzle-orm";
import { verifyAccessToken } from "./services/authToken";

export type SessionUser = {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
};

export type TrpcContext = {
  req: Request;
  resHeaders: Headers;
  user: SessionUser | null;
  /** Derived from the server transport. Direct in-process callers share unknown. */
  clientIp?: string;
};

export async function getSessionUserFromRequest(req: Request): Promise<SessionUser | null> {
  const auth = req.headers.get("authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const token = await verifyAccessToken(match[1]);
    if (!token) return null;
    const rows = await getDb().select().from(users).where(eq(users.id, token.userId)).limit(1);
    const u = rows[0];
    if (!u || u.status !== "approved" || u.tokenVersion !== token.tokenVersion) return null;
    return { id: u.id, username: u.username, displayName: u.displayName, role: u.role };
  } catch {
    return null;
  }
}

export async function createContext(
  opts: FetchCreateContextFnOptions,
  clientIp = "unknown",
): Promise<TrpcContext> {
  const base = { req: opts.req, resHeaders: opts.resHeaders, user: null as SessionUser | null, clientIp };

  base.user = await getSessionUserFromRequest(opts.req);
  return base;
}
