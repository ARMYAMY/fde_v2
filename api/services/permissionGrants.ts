/**
 * 报价/合同审批授权：管理员之外的“指定审批人”。
 *
 * 表通过 schema_migrations 幂等创建（部署无需额外执行脚本），
 * 权限键只允许 quote:approve / contract:finalize 两项，避免变成第二套角色系统。
 */
import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { userPermissions, users } from "@db/schema";
import { getDb, getSqliteClient } from "../queries/connection";
import { PERMISSIONS, type PermissionKey } from "./quoteAccessPolicy";

export const PERMISSION_MIGRATION_ID = "20261119_user_permissions_v1";

const PERMISSION_VALUES: readonly string[] = [PERMISSIONS.quoteApprove, PERMISSIONS.contractFinalize];

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_VALUES.includes(value);
}

export function migrateUserPermissions(db: Database.Database) {
  const hasMigrations = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (hasMigrations && db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(PERMISSION_MIGRATION_ID)) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS user_permissions (
        user_id INTEGER NOT NULL REFERENCES users(id),
        permission TEXT NOT NULL,
        granted_by INTEGER REFERENCES users(id),
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY (user_id, permission)
      );
      CREATE INDEX IF NOT EXISTS idx_user_permissions_permission ON user_permissions(permission, user_id);
      INSERT OR IGNORE INTO schema_migrations(id) VALUES ('${PERMISSION_MIGRATION_ID}');
    `);
  })();
}

export function ensurePermissionSchema() {
  migrateUserPermissions(getSqliteClient());
}

/** 每次读取前确保表存在；空库/旧库首次访问时自动建表。 */
export async function loadPermissionGrants(userId: number): Promise<Set<PermissionKey>> {
  ensurePermissionSchema();
  const rows = await getDb()
    .select({ permission: userPermissions.permission })
    .from(userPermissions)
    .where(eq(userPermissions.userId, userId));
  return new Set(rows.map(row => row.permission).filter(isPermissionKey));
}

export async function listPermissionGrants() {
  ensurePermissionSchema();
  return getDb()
    .select({
      userId: userPermissions.userId,
      permission: userPermissions.permission,
      grantedBy: userPermissions.grantedBy,
      createdAt: userPermissions.createdAt,
    })
    .from(userPermissions);
}

export async function grantPermission(actorUserId: number, targetUserId: number, permission: string) {
  ensurePermissionSchema();
  if (!isPermissionKey(permission)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "不支持的权限项" });
  }
  const target = await getDb().select({ id: users.id }).from(users).where(eq(users.id, targetUserId)).limit(1);
  if (!target[0]) throw new TRPCError({ code: "NOT_FOUND", message: "账号不存在" });
  getSqliteClient()
    .prepare("INSERT OR IGNORE INTO user_permissions (user_id, permission, granted_by) VALUES (?, ?, ?)")
    .run(targetUserId, permission, actorUserId);
  return { userId: targetUserId, permission };
}

export async function revokePermission(targetUserId: number, permission: string) {
  ensurePermissionSchema();
  if (!isPermissionKey(permission)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "不支持的权限项" });
  }
  getSqliteClient()
    .prepare("DELETE FROM user_permissions WHERE user_id = ? AND permission = ?")
    .run(targetUserId, permission);
  return { userId: targetUserId, permission };
}
