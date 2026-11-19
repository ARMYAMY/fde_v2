import { z } from "zod";
import { createRouter, adminQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { users } from "@db/schema";
import { newPasswordSchema } from "../services/newPassword";
import { eq, desc } from "drizzle-orm";
import {
  changeAccountRole,
  resetAccountPassword,
  transitionAccountStatus,
} from "../services/accountLifecycle";
import { grantPermission, listPermissionGrants, revokePermission } from "../services/permissionGrants";
import { PERMISSIONS } from "../services/quoteAccessPolicy";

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
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "approve");
    }),

  // ── 拒绝 ──
  reject: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "reject");
    }),

  // ── 禁用（立即踢下线：tokenVersion +1）──
  disable: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "disable");
    }),

  // ── 启用（恢复为 approved）──
  enable: adminQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "enable");
    }),

  // ── 设置角色 ──
  setRole: adminQuery
    .input(z.object({ id: z.number(), role: z.enum(["admin", "user"]) }))
    .mutation(async ({ input, ctx }) => {
      return changeAccountRole(ctx.user, input.id, input.role);
    }),

  // ── 业务授权：报价审批 / 合同定稿（管理员之外可指定审批人）──
  grants: adminQuery.query(async () => listPermissionGrants()),

  grantPermission: adminQuery
    .input(z.object({ userId: z.number().int().positive(), permission: z.enum([PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize]) }))
    .mutation(async ({ input, ctx }) => {
      return grantPermission(ctx.user.id, input.userId, input.permission);
    }),

  revokePermission: adminQuery
    .input(z.object({ userId: z.number().int().positive(), permission: z.enum([PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize]) }))
    .mutation(async ({ input }) => {
      return revokePermission(input.userId, input.permission);
    }),

  // ── 重置密码（重置后旧 token 全部失效）──
  resetPassword: adminQuery
    .input(z.object({ id: z.number(), newPassword: newPasswordSchema }))
    .mutation(async ({ input, ctx }) => {
      return resetAccountPassword(ctx.user, input.id, input.newPassword);
    }),
});
