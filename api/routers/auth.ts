import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { createRouter, publicQuery, accountQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users } from "@db/schema";
import { newPasswordSchema } from "../services/newPassword";
import { eq } from "drizzle-orm";
import { loginWithPassword, LoginRejectedError } from "../application/identity/login";
import { changeOwnPassword } from "../services/accountLifecycle";
import { hashPassword } from "../services/passwords";

import { checkRegisterAttempts, recordRegisterAttempt } from "../services/passwordAttempts";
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
      try {
        const result = await loginWithPassword(input, ctx.clientAddress || "");
        // Set the browser session only after the complete login use case succeeds.
        ctx.resHeaders.append("Set-Cookie", serializeAuthCookie(result.token, ctx.req));
        return result;
      } catch (error) {
        if (error instanceof LoginRejectedError) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: error.message });
        }
        throw error;
      }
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
