/**
 * 成员开通（管理员侧）。
 *
 * 现状边界（2026-11-23 审计）：
 * - 本系统账号主数据在本地 `users` 表，登录仍走本地密码 / GitHub OAuth；
 * - Keycloak 目前只用于 openJiuwen 中台的服务账号（client_credentials），
 *   没有 Keycloak Admin API、没有用户同步、也没有 OIDC/SSO 登录；
 * - 因此本服务只做「按 Keycloak 用户名登记本系统成员映射」，不调用、也不代建
 *   Keycloak 账号。账号主数据仍在本系统 `users` 表；Keycloak 停用/改密不会自动
 *   同步，必须在本系统禁用或重置密码（SSO 接入后应以 Keycloak 身份为准）。
 *
 * 管理员直接添加即视为已批准（添加动作本身就是审批）；该接口仅管理员可用，
 * 新成员默认普通成员 + 零业务授权，角色与授权仍受既有校验与审计约束。
 */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { auditLogs, userPermissions, users } from "@db/schema";
import { getDb, getSqliteClient } from "../queries/connection";
import { migrateGithubOAuthSchema } from "./githubOAuthSchema";
import { ensurePermissionSchema, isPermissionKey } from "./permissionGrants";
import { hashPassword } from "./passwords";

/** 管理员在页面按 Keycloak 用户名建立映射时写入的账号来源标记。 */
export const KEYCLOAK_MAPPED_SOURCE = "keycloak";

/**
 * 仅建立映射、未设置本地初始密码时的占位哈希。
 * 它不以 scrypt 前缀开头，verifyPassword 的任意密码比对都不会通过，
 * 避免出现“看起来可登录”的伪造凭证；管理员之后可通过「重置密码」开通本地登录。
 */
export const MAPPED_ACCOUNT_PASSWORD_HASH = "!keycloak-mapped:no-local-credential";

export type MemberProvisionActor = { id: number; role: string };

export type CreateMemberInput = {
  username: string;
  displayName?: string;
  realName?: string;
  role: "user" | "admin";
  permissions?: readonly string[];
  initialPassword?: string;
};

export type CreateMemberResult = {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
  status: string;
  source: string;
  grantedPermissions: string[];
  hasLocalPassword: boolean;
};

function badRequest(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

/** 唯一索引兜底：预检查与并发插入之间仍可能撞车，统一转成可读冲突文案。 */
function isUniqueUsernameError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT") return true;
  return /UNIQUE constraint failed: users\.username/i.test(String((error as Error | null)?.message ?? ""));
}

export async function createMemberAccount(
  actor: MemberProvisionActor,
  input: CreateMemberInput,
): Promise<CreateMemberResult> {
  if (actor.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "需要管理员权限" });
  }

  const username = input.username.trim();
  if (username.length < 2 || username.length > 50) {
    badRequest("用户名需要 2–50 个字符");
  }
  if (/\s/.test(username)) {
    badRequest("用户名不能包含空白字符");
  }

  const role = input.role;
  const permissions = [...new Set(input.permissions ?? [])];
  for (const permission of permissions) {
    if (!isPermissionKey(permission)) {
      badRequest(`不支持的权限项：${permission}`);
    }
  }
  if (role === "admin" && permissions.length > 0) {
    badRequest("管理员默认拥有全部业务权限，无需单独授权");
  }
  if (role === "admin" && !input.initialPassword) {
    badRequest("添加管理员必须设置初始登录密码，否则该管理员无法登录");
  }

  // 旧库首次访问时补齐 source/real_name 列与业务授权表，保持与列表接口同一套幂等迁移。
  migrateGithubOAuthSchema(getSqliteClient());
  ensurePermissionSchema();

  const db = getDb();
  const existing = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username))
    .limit(1)
    .get();
  if (existing) {
    conflict(`用户名「${username}」已存在，请先在列表中确认是否已添加`);
  }

  const hasLocalPassword = Boolean(input.initialPassword);
  const passwordHash = input.initialPassword
    ? await hashPassword(input.initialPassword)
    : MAPPED_ACCOUNT_PASSWORD_HASH;
  const displayName = input.displayName?.trim() || username;
  const realName = input.realName?.trim() || null;

  try {
    return db.transaction(tx => {
      const inserted = tx
        .insert(users)
        .values({
          username,
          passwordHash,
          displayName,
          realName,
          source: KEYCLOAK_MAPPED_SOURCE,
          role,
          status: "approved",
          // 映射账号首次登录必须改密；仅映射账号则在管理员重置密码后同样强制改密。
          mustChangePassword: true,
          tokenVersion: 0,
        })
        .returning({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          role: users.role,
          status: users.status,
          source: users.source,
        })
        .get();

      for (const permission of permissions) {
        tx.insert(userPermissions)
          .values({ userId: inserted.id, permission, grantedBy: actor.id })
          .run();
      }

      tx.insert(auditLogs)
        .values({
          actorUserId: actor.id,
          entityType: "user",
          entityId: inserted.id,
          action: "account.created",
          beforeJson: null,
          afterJson: {
            username,
            role,
            source: KEYCLOAK_MAPPED_SOURCE,
            grantedPermissions: permissions,
            hasLocalPassword,
          },
          source: "human",
        })
        .run();

      return {
        ...inserted,
        grantedPermissions: permissions,
        hasLocalPassword,
      };
    }, { behavior: "immediate" });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (isUniqueUsernameError(error)) {
      conflict(`用户名「${username}」已存在，请先在列表中确认是否已添加`);
    }
    throw error;
  }
}
