import { accountRoles } from "@contracts/accountRole";
import { z } from "zod";
import { createRouter, adminQuery } from "../middleware";
import { getDb, getSqliteClient } from "../queries/connection";
import { loginLogs, users } from "@db/schema";
import { newPasswordSchema } from "../services/newPassword";
import { eq, desc, max, sql } from "drizzle-orm";
import {
  changeAccountRole,
  resetAccountPassword,
  transitionAccountStatus,
} from "../services/accountLifecycle";
import { grantPermission, listPermissionGrants, revokePermission } from "../services/permissionGrants";
import { PERMISSIONS } from "../services/quoteAccessPolicy";
import { migrateUserAdminSchema } from "../services/userAdminSchema";
import { migrateGithubOAuthSchema } from "../services/githubOAuthSchema";
import { createMemberAccount } from "../services/memberProvisioning";
import { passwordRoute } from "../../domain/identity/passwordRecovery";

const id = z.number().int().positive();

/**
 * 成员用户名：先 trim 再校验，避免把首尾空格写进唯一索引；
 * Keycloak 用户名一般不含空白，这里统一拒绝，保证映射按完全一致的用户名匹配。
 */
const memberUsername = z
  .string()
  .max(50, "用户名最多 50 个字符")
  .transform(value => value.trim())
  .refine(value => value.length >= 2, "用户名至少需要 2 个字符")
  .refine(value => !/\s/.test(value), "用户名不能包含空白字符");

export const userAdminRouter = createRouter({
  // ── 待审批用户 ──
  pendingList: adminQuery.query(async () => {
    migrateUserAdminSchema(getSqliteClient());
    migrateGithubOAuthSchema(getSqliteClient());
    const db = getDb();
    return db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        realName: users.realName,
        source: users.source,
        githubId: users.githubId,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.status, "pending"))
      .orderBy(desc(users.createdAt));
  }),

  // ── 待审批数量（角标用，管理员轮询）──
  pendingCount: adminQuery.query(async () => {
    migrateUserAdminSchema(getSqliteClient());
    migrateGithubOAuthSchema(getSqliteClient());
    const db = getDb();
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(eq(users.status, "pending"));
    return { count: Number(rows[0]?.count) || 0 };
  }),

  // ── 全部用户 ──
  list: adminQuery.query(async () => {
    migrateUserAdminSchema(getSqliteClient());
    migrateGithubOAuthSchema(getSqliteClient());
    const db = getDb();
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        realName: users.realName,
        source: users.source,
        githubId: users.githubId,
        passwordHash: users.passwordHash,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.id);
    // 最近一次成功登录：成员卡片展示用，不单独新增审计接口。
    const lastLogins = await db
      .select({ userId: loginLogs.userId, lastLoginAt: max(loginLogs.createdAt) })
      .from(loginLogs)
      .where(eq(loginLogs.success, 1))
      .groupBy(loginLogs.userId);
    const toDate = (val: unknown): Date | null => {
      if (!val) return null;
      if (val instanceof Date) return val;
      const num = Number(val);
      if (Number.isFinite(num)) {
        return new Date(num < 1e11 ? num * 1000 : num);
      }
      const d = new Date(String(val));
      return isNaN(d.getTime()) ? null : d;
    };
    const lastLoginByUser = new Map(lastLogins.map(item => [item.userId, toDate(item.lastLoginAt)]));
    return rows.map(({ passwordHash, ...profile }) => ({
      ...profile, passwordRoute: passwordRoute({ ...profile, passwordHash }),
      lastLoginAt: lastLoginByUser.get(profile.id) ?? null,
    }));
  }),

  // ── 批准 ──
  approve: adminQuery
    .input(z.object({ id }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "approve");
    }),

  // ── 拒绝 ──
  reject: adminQuery
    .input(z.object({ id }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "reject");
    }),

  // ── 禁用（立即踢下线：tokenVersion +1）──
  disable: adminQuery
    .input(z.object({ id }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "disable");
    }),

  // ── 启用（恢复为 approved）──
  enable: adminQuery
    .input(z.object({ id }))
    .mutation(async ({ input, ctx }) => {
      return transitionAccountStatus(ctx.user, input.id, "enable");
    }),

  // ── 设置角色 ──
  setRole: adminQuery
    .input(z.object({ id, role: z.enum(accountRoles) }))
    .mutation(async ({ input, ctx }) => {
      return changeAccountRole(ctx.user, input.id, input.role);
    }),

  // ── 添加成员：按 Keycloak 用户名建立本系统成员映射 ──
  // 不调用 Keycloak Admin API，也不代建外部账号；管理员需先在 Keycloak 创建用户，
  // 再在此登记映射、分配本系统角色与业务授权。接口仅管理员可用，新成员默认最小权限。
  createMember: adminQuery
    .input(
      z.object({
        username: memberUsername,
        displayName: z.string().max(100).optional(),
        realName: z.string().max(100).optional(),
        role: z.enum(["admin", "user"]).default("user"),
        permissions: z
          .array(z.enum([PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize]))
          .max(2)
          .optional(),
        initialPassword: newPasswordSchema.optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return createMemberAccount(ctx.user, {
        username: input.username,
        displayName: input.displayName,
        realName: input.realName,
        role: input.role,
        permissions: input.permissions,
        initialPassword: input.initialPassword,
      });
    }),

  // ── 业务授权：报价审批 / 合同定稿（管理员之外可指定审批人）──
  grants: adminQuery.query(async () => listPermissionGrants()),

  grantPermission: adminQuery
    .input(z.object({ userId: id, permission: z.enum([PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize]) }))
    .mutation(async ({ input, ctx }) => {
      return grantPermission(ctx.user.id, input.userId, input.permission);
    }),

  revokePermission: adminQuery
    .input(z.object({ userId: id, permission: z.enum([PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize]) }))
    .mutation(async ({ input }) => {
      return revokePermission(input.userId, input.permission);
    }),

  // ── 重置密码（重置后旧 token 全部失效）──
  resetPassword: adminQuery
    .input(z.object({ id, newPassword: newPasswordSchema }))
    .mutation(async ({ input, ctx }) => {
      return resetAccountPassword(ctx.user, input.id, input.newPassword);
    }),

  // ── 设置真实姓名（用于合同与报价等法定单据出具与签署） ──
  setRealName: adminQuery
    .input(z.object({ id, realName: z.string().max(100) }))
    .mutation(async ({ input }) => {
      migrateGithubOAuthSchema(getSqliteClient());
      const db = getDb();
      await db
        .update(users)
        .set({ realName: input.realName.trim() || null })
        .where(eq(users.id, input.id));
      return { success: true };
    }),
});
