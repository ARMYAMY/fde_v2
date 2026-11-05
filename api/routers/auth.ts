import { z } from "zod";
import { createRouter, publicQuery, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users, loginLogs } from "@db/schema";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { issueAccessToken } from "../services/authToken";
import { changeOwnPassword } from "../services/accountLifecycle";
import { hashPassword, verifyPassword } from "../services/passwords";
import { authLimits } from "../services/authLimits";

export const authRouter = createRouter({
  // ── 注册：默认 pending，待管理员审批 ──
  register: publicQuery
    .input(
      z.object({
        username: z.string().min(3).max(50),
        password: z.string().min(10).max(100),
        displayName: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      authLimits.register(ctx.clientIp ?? "unknown");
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
        passwordHash: await hashPassword(input.password),
        displayName: input.displayName || input.username,
        role: "user",
        status: "pending",
      });
      return { success: true, message: "注册成功，请等待管理员审批后登录" };
    }),

  // ── 登录：校验状态、签发 JWT、记日志、密码无感升级 ──
  login: publicQuery
    .input(z.object({ username: z.string().max(50), password: z.string().max(100) }))
    .mutation(async ({ input, ctx }) => {
      const completeAttempt = authLimits.login(ctx.clientIp ?? "unknown", input.username);
      let success = false;
      try {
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
            ip: ctx.clientIp ?? "unknown",
            success: 0,
          });
          throw new Error(msg);
        };

        if (found.length === 0) {
          await fail("用户名或密码错误");
        }
        const u = found[0];
        const check = await verifyPassword(input.password, u.passwordHash);
        if (!check.ok) {
          await fail("用户名或密码错误");
        }
        if (u.status === "pending") {
          await fail("账号待管理员审批，暂时无法登录");
        }
        if (u.status === "rejected") {
          await fail("注册申请已被拒绝，请联系管理员");
        }
        if (u.status === "disabled") {
          await fail("账号已被禁用，请联系管理员");
        }
        if (u.status !== "approved") {
          await fail("账号当前不可登录，请联系管理员");
        }

        // 旧哈希无感升级为 scrypt
        if (check.needUpgrade) {
          const upgraded = await hashPassword(input.password);
          const changed = db
            .update(users)
            .set({ passwordHash: upgraded })
            .where(and(eq(users.id, u.id), eq(users.passwordHash, u.passwordHash), eq(users.tokenVersion, u.tokenVersion), eq(users.status, "approved")))
            .run();
          if (changed.changes !== 1) throw new TRPCError({ code: "UNAUTHORIZED", message: "账号凭证已更新，请重新登录" });
          u.passwordHash = upgraded;
        }

        // Password derivation yields to other requests; do not issue a session for
        // credentials or account state changed while it was running.
        const current = db.select().from(users).where(eq(users.id, u.id)).get();
        if (!current || current.status !== "approved" || current.tokenVersion !== u.tokenVersion || current.passwordHash !== u.passwordHash) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: "账号凭证已更新，请重新登录" });
        }

        await db.insert(loginLogs).values({
          userId: u.id,
          username: u.username,
          ip: ctx.clientIp ?? "unknown",
          success: 1,
        });

        const token = await issueAccessToken(u.id, u.tokenVersion);
        success = true;
        return {
          token,
          user: {
            id: u.id,
            username: u.username,
            displayName: u.displayName,
            role: u.role,
          },
        };
      } finally {
        completeAttempt(success);
      }
    }),

  // ── 当前登录用户信息 ──
  me: protectedQuery.query(({ ctx }) => ({ user: ctx.user })),

  // ── 修改自己的密码（改完全部旧 token 失效）──
  changePassword: protectedQuery
    .input(z.object({ oldPassword: z.string().max(100), newPassword: z.string().min(10).max(100) }))
    .mutation(async ({ input, ctx }) => {
      return changeOwnPassword(ctx.user.id, input.oldPassword, input.newPassword);
    }),
});
