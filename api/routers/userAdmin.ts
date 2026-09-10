import { z } from "zod";
import { randomBytes, scryptSync } from "crypto";
import { createRouter, adminQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users } from "@db/schema";
import { eq, desc } from "drizzle-orm";

function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export const userAdminRouter = createRouter({
  // ── 待审批用户 ──
  pendingList: adminQuery.query(async () => {
    const db = getDb();
    return db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.status, "pending"))
      .orderBy(desc(users.createdAt));
  }),

  // ── 待审批数量（角标用，管理员轮询）──
  pendingCount: adminQuery.query(async () => {
    const db = getDb();
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.status, "pending"));
    return { count: rows.length };
  }),

  // ── 全部用户 ──
  list: adminQuery.query(async () => {
    const db = getDb();
    return db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.id);
  }),

  // ── 批准 ──
  approve: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.update(users).set({ status: "approved" }).where(eq(users.id, input.id));
      return { success: true };
    }),

  // ── 拒绝 ──
  reject: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.update(users).set({ status: "rejected" }).where(eq(users.id, input.id));
      return { success: true };
    }),

  // ── 禁用（立即踢下线：tokenVersion +1）──
  disable: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      if (input.id === ctx.user.id) throw new Error("不能禁用当前登录的管理员账号");
      const db = getDb();
      const rows = await db.select().from(users).where(eq(users.id, input.id)).limit(1);
      if (!rows[0]) throw new Error("用户不存在");
      await db
        .update(users)
        .set({ status: "rejected", tokenVersion: rows[0].tokenVersion + 1 })
        .where(eq(users.id, input.id));
      return { success: true };
    }),

  // ── 启用（恢复为 approved）──
  enable: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.update(users).set({ status: "approved" }).where(eq(users.id, input.id));
      return { success: true };
    }),

  // ── 设置角色 ──
  setRole: adminQuery
    .input(z.object({ id: z.number(), role: z.enum(["admin", "user"]) }))
    .mutation(async ({ input, ctx }) => {
      if (input.id === ctx.user.id && input.role === "user") {
        throw new Error("不能取消自己的管理员权限");
      }
      const db = getDb();
      await db.update(users).set({ role: input.role }).where(eq(users.id, input.id));
      return { success: true };
    }),

  // ── 重置密码（重置后旧 token 全部失效）──
  resetPassword: adminQuery
    .input(z.object({ id: z.number(), newPassword: z.string().min(4).max(100) }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const rows = await db.select().from(users).where(eq(users.id, input.id)).limit(1);
      if (!rows[0]) throw new Error("用户不存在");
      await db
        .update(users)
        .set({
          passwordHash: hashPasswordScrypt(input.newPassword),
          tokenVersion: rows[0].tokenVersion + 1,
        })
        .where(eq(users.id, input.id));
      return { success: true };
    }),
});
