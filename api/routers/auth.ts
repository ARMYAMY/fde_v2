import { z } from "zod";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { SignJWT } from "jose";
import { createRouter, publicQuery, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users, loginLogs } from "@db/schema";
import { eq } from "drizzle-orm";
import { JWT_SECRET } from "../context";

const TOKEN_TTL_SECONDS = 7 * 24 * 3600; // 7 天
const LEGACY_SALT = "ai-fde-salt-2026";

// ── 密码哈希：scrypt（新）与 legacy sha256（旧，兼容迁移）──

function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): { ok: boolean; needUpgrade: boolean } {
  if (stored.startsWith("scrypt:")) {
    const [, salt, hash] = stored.split(":");
    const candidate = scryptSync(password, salt, 64);
    const target = Buffer.from(hash, "hex");
    const ok = candidate.length === target.length && timingSafeEqual(candidate, target);
    return { ok, needUpgrade: false };
  }
  // legacy: sha256(password + 固定盐)
  const legacy = createHash("sha256").update(password + LEGACY_SALT).digest("hex");
  return { ok: legacy === stored, needUpgrade: legacy === stored };
}

async function issueToken(userId: number, tokenVersion: number): Promise<string> {
  return new SignJWT({ tv: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(JWT_SECRET);
}

function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    ""
  );
}

export const authRouter = createRouter({
  // ── 注册：默认 pending，待管理员审批 ──
  register: publicQuery
    .input(
      z.object({
        username: z.string().min(3).max(50),
        password: z.string().min(4).max(100),
        displayName: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const existing = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      if (existing.length > 0) {
        throw new Error("用户名已存在");
      }
      await db.insert(users).values({
        username: input.username,
        passwordHash: hashPasswordScrypt(input.password),
        displayName: input.displayName || input.username,
        role: "user",
        status: "pending",
      });
      return { success: true, message: "注册成功，请等待管理员审批后登录" };
    }),

  // ── 登录：校验状态、签发 JWT、记日志、密码无感升级 ──
  login: publicQuery
    .input(z.object({ username: z.string(), password: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const found = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);

      const fail = async (msg: string) => {
        await db.insert(loginLogs).values({
          userId: found[0]?.id ?? null,
          username: input.username,
          ip: clientIp(ctx.req),
          success: 0,
        });
        throw new Error(msg);
      };

      if (found.length === 0) {
        await fail("用户名或密码错误");
      }
      const u = found[0];
      const check = verifyPassword(input.password, u.passwordHash);
      if (!check.ok) {
        await fail("用户名或密码错误");
      }
      if (u.status === "pending") {
        await fail("账号待管理员审批，暂时无法登录");
      }
      if (u.status === "rejected") {
        await fail("账号已被禁用，请联系管理员");
      }

      // 旧哈希无感升级为 scrypt
      if (check.needUpgrade) {
        await db
          .update(users)
          .set({ passwordHash: hashPasswordScrypt(input.password) })
          .where(eq(users.id, u.id));
      }

      await db.insert(loginLogs).values({
        userId: u.id,
        username: u.username,
        ip: clientIp(ctx.req),
        success: 1,
      });

      const token = await issueToken(u.id, u.tokenVersion);
      return {
        token,
        user: {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          role: u.role,
        },
      };
    }),

  // ── 当前登录用户信息 ──
  me: protectedQuery.query(({ ctx }) => ({ user: ctx.user })),

  // ── 修改自己的密码（改完全部旧 token 失效）──
  changePassword: protectedQuery
    .input(z.object({ oldPassword: z.string(), newPassword: z.string().min(4).max(100) }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const rows = await db.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
      const u = rows[0];
      if (!u) throw new Error("用户不存在");
      const check = verifyPassword(input.oldPassword, u.passwordHash);
      if (!check.ok) throw new Error("原密码错误");
      await db
        .update(users)
        .set({
          passwordHash: hashPasswordScrypt(input.newPassword),
          tokenVersion: u.tokenVersion + 1,
        })
        .where(eq(users.id, u.id));
      return { success: true };
    }),
});
