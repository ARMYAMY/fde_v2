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
};

export async function createContext(
  opts: FetchCreateContextFnOptions,
): Promise<TrpcContext> {
  const base = { req: opts.req, resHeaders: opts.resHeaders, user: null as SessionUser | null };

  const auth = opts.req.headers.get("authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return base;

  try {
    const token = await verifyAccessToken(match[1]);
    if (!token) return base;

    // 校验用户存在、已批准、token 版本一致（禁用/踢人立即生效）
    const db = getDb();
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.id, token.userId))
      .limit(1);
    const u = rows[0];
    if (!u || u.status !== "approved" || u.tokenVersion !== token.tokenVersion) {
      return base;
    }

    base.user = {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
    };
    return base;
  } catch {
    return base; // token 无效/过期，视为未登录
  }
}
