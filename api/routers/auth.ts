import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createRouter, publicQuery, accountQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users, loginLogs } from "@db/schema";
import { newPasswordSchema } from "../services/newPassword";
import { and, eq } from "drizzle-orm";
import { issueAccessToken } from "../services/authToken";
import { changeOwnPassword } from "../services/accountLifecycle";
import { hashPassword, verifyPassword } from "../services/passwords";

import { checkPasswordAttempts, clearAccountFailures, recordPasswordFailure, checkRegisterAttempts, recordRegisterAttempt } from "../services/passwordAttempts";
import { serializeAuthCookie, serializeLogoutCookie } from "../services/authCookie";

export const authRouter = createRouter({
  // ── 注册：默认 pending，待管理员审批 ──
  register: publicQuery
    .input(
      z.object({
        username: z.string().min(2, "用户名至少需要2个字符").max(50, "用户名最多为50个字符"),
        password: newPasswordSchema,
        displayName: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const address = ctx.clientAddress || "";
      // 注册限流（未认证写入面）：每 IP 5 分钟最多 5 次提交。
      checkRegisterAttempts(address);
      recordRegisterAttempt(address);
      const existing = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      if (existing.length > 0) {
        // 防枚举：与成功路径返回同一文案，不在响应中区分用户名是否已存在。
        return { success: true, message: "注册申请已提交；若用户名可用，将在管理员审批后生效" };
      }
      await db.insert(users).values({
        username: input.username,
        passwordHash: await hashPassword(input.password),
        displayName: input.displayName || input.username,
        role: "user",
        status: "pending",
      });
      return { success: true, message: "注册申请已提交；若用户名可用，将在管理员审批后生效" };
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

      const address = ctx.clientAddress || "";
      checkPasswordAttempts(found[0]?.id, address);
      const fail = async (msg: string) => {
        await db.insert(loginLogs).values({
          userId: found[0]?.id ?? null,
          username: input.username,
          ip: address,
          success: 0,
        });
        throw new TRPCError({ code: "UNAUTHORIZED", message: msg });
      };

      if (found.length === 0) {
        recordPasswordFailure(undefined, address);
        await fail("用户名或密码错误");
      }
      const u = found[0];
      const check = await verifyPassword(input.password, u.passwordHash);
      if (!check.ok) {
        recordPasswordFailure(u.id, address);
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
        await db
          .update(users)
          .set({ passwordHash: await hashPassword(input.password) })
          .where(and(eq(users.id, u.id), eq(users.passwordHash, u.passwordHash)));
      }

      await db.insert(loginLogs).values({
        userId: u.id,
        username: u.username,
        ip: address,
        success: 1,
      });

      clearAccountFailures(u.id);
      const passwordChangeOnly = u.mustChangePassword || input.password === "1234";
      const token = await issueAccessToken(u.id, u.tokenVersion, passwordChangeOnly);
      // 浏览器登录态放 HttpOnly Cookie（前端不再把长期 token 写 localStorage）。
      ctx.resHeaders.append("Set-Cookie", serializeAuthCookie(token, ctx.req));
      return {
        token,
        user: {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          realName: u.realName,
          source: u.source,
          role: u.role,
          passwordChangeOnly,
        },
      };
    }),

  // ── 退出：清除 HttpOnly Cookie（token 本身仍由 tokenVersion 约束）──
  logout: publicQuery.mutation(({ ctx }) => {
    ctx.resHeaders.append("Set-Cookie", serializeLogoutCookie(ctx.req));
    return { success: true };
  }),

  // ── 当前登录用户信息 ──
  me: accountQuery.query(({ ctx }) => ({ user: ctx.user })),

  // ── 修改自己的密码（改完全部旧 token 失效）──
  changePassword: accountQuery
    .input(z.object({ oldPassword: z.string(), newPassword: newPasswordSchema }))
    .mutation(async ({ input, ctx }) => {
      return changeOwnPassword(ctx.user.id, input.oldPassword, input.newPassword, ctx.clientAddress || "");
    }),
});
