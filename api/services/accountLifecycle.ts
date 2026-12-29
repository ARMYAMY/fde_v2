import type { AccountRole } from "@contracts/accountRole";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { auditLogs, users } from "@db/schema";
import { getDb } from "../queries/connection";
import { checkPasswordAttempts, clearAccountFailures, recordPasswordFailure } from "./passwordAttempts";
import { hashPassword, verifyPassword } from "./passwords";
import { passwordRoute } from "../../domain/identity/passwordRecovery";

export const ACCOUNT_STATUSES = ["pending", "approved", "rejected", "disabled"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export type AccountAction = "approve" | "reject" | "disable" | "enable";
export type AccountActor = { id: number; role: string };
type AccountTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

const TRANSITIONS: Record<AccountAction, Partial<Record<AccountStatus, AccountStatus>>> = {
  approve: { pending: "approved", rejected: "approved" },
  reject: { pending: "rejected" },
  disable: { approved: "disabled" },
  enable: { disabled: "approved" },
};

export function nextAccountStatus(action: AccountAction, current: string): AccountStatus | null {
  if (!ACCOUNT_STATUSES.includes(current as AccountStatus)) return null;
  return TRANSITIONS[action][current as AccountStatus] ?? null;
}

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

function getTargetOrThrow(tx: AccountTransaction, id: number) {
  const target = tx.select().from(users).where(eq(users.id, id)).limit(1).get();
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "用户不存在" });
  return target;
}

function assertAdminContinuity(
  tx: AccountTransaction,
  target: { role: string; status: string },
  removesApprovedAdmin: boolean
) {
  if (!removesApprovedAdmin || target.role !== "admin" || target.status !== "approved") return;
  const row = tx
    .select({ count: sql<number>`count(*)` })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.status, "approved")))
    .get();
  if ((row?.count ?? 0) <= 1) {
    throw new TRPCError({ code: "FORBIDDEN", message: "系统必须至少保留一个正常管理员" });
  }
}

export function transitionAccountStatus(
  actor: AccountActor,
  targetId: number,
  action: AccountAction
) {
  const db = getDb();
  return db.transaction((tx) => {
    const target = getTargetOrThrow(tx, targetId);
    const current = getTargetOrThrow(tx, actor.id);
    if (current.role !== "admin" || current.status !== "approved" || current.mustChangePassword)
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号已无权修改成员状态" });
    const nextStatus = nextAccountStatus(action, target.status);
    if (!nextStatus) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `不能对当前状态“${target.status}”执行该操作`,
      });
    }
    if (action === "disable" && actor.id === targetId) {
      throw new TRPCError({ code: "FORBIDDEN", message: "不能禁用当前登录的管理员账号" });
    }
    assertAdminContinuity(
      tx,
      target,
      target.status === "approved" && nextStatus !== "approved"
    );

    const result = tx
      .update(users)
      .set({ status: nextStatus, tokenVersion: sql`${users.tokenVersion} + 1` })
      .where(and(eq(users.id, targetId), eq(users.status, target.status)))
      .run();
    if (result.changes !== 1) conflict("账号状态已被其他管理员修改，请刷新后重试");

    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "user",
        entityId: targetId,
        action: `account.${action}`,
        beforeJson: { status: target.status, role: target.role },
        afterJson: { status: nextStatus, role: target.role },
        source: "human",
      })
      .run();
    return { success: true as const, status: nextStatus };
  }, { behavior: "immediate" });
}

export function changeAccountRole(actor: AccountActor, targetId: number, role: AccountRole) {
  const db = getDb();
  return db.transaction((tx) => {
    const current = getTargetOrThrow(tx, actor.id);
    if (current.role !== "admin" || current.status !== "approved" || current.mustChangePassword)
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号已无权分配角色" });
    const target = getTargetOrThrow(tx, targetId);
    if (target.status !== "approved")
      throw new TRPCError({ code: "FORBIDDEN", message: "请先启用账号再调整角色" });
    if (target.role === role) return { success: true as const, role };
    if (actor.id === targetId && role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "不能取消自己的管理员权限" });
    }
    assertAdminContinuity(
      tx,
      target,
      target.role === "admin" && role !== "admin"
    );
    const result = tx
      .update(users)
      .set({ role, tokenVersion: sql`${users.tokenVersion} + 1` })
      .where(and(eq(users.id, targetId), eq(users.role, target.role)))
      .run();
    if (result.changes !== 1) conflict("用户角色已被其他管理员修改，请刷新后重试");
    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "user",
        entityId: targetId,
        action: "account.role_changed",
        beforeJson: { status: target.status, role: target.role },
        afterJson: { status: target.status, role },
        source: "human",
      })
      .run();
    return { success: true as const, role };
  }, { behavior: "immediate" });
}

export async function resetAccountPassword(actor: AccountActor, targetId: number, newPassword: string) {
  const db = getDb();
  const before = db.select({ version: users.tokenVersion, hash: users.passwordHash })
    .from(users).where(eq(users.id, targetId)).get();
  if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "用户不存在" });
  const [passwordHash, previous] = await Promise.all([
    hashPassword(newPassword), verifyPassword(newPassword, before.hash),
  ]);
  const updated = db.transaction((tx) => {
    const admin = getTargetOrThrow(tx, actor.id);
    if (admin.role !== "admin" || admin.status !== "approved" || admin.mustChangePassword) {
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号已无权重置密码" });
    }
    const target = getTargetOrThrow(tx, targetId);
    if (target.tokenVersion !== before.version || target.passwordHash !== before.hash)
      conflict("用户凭证已变化，请刷新后重新核实");
    if (target.role === "admin" && actor.id !== targetId) {
      throw new TRPCError({ code: "FORBIDDEN", message: "不能重置其他管理员的密码，请由该管理员自行修改" });
    }
    const route = passwordRoute(target);
    if (route === "github" || route === "unavailable")
      throw new TRPCError({ code: "FORBIDDEN", message: "请通过原登录服务找回密码" });
    if (target.status !== "approved")
      throw new TRPCError({ code: "FORBIDDEN", message: "只有已启用的账号可以重置本地密码" });
    if (previous.ok)
      throw new TRPCError({ code: "BAD_REQUEST", message: "临时密码不能与原密码相同" });
    const result = tx
      .update(users)
      .set({
        mustChangePassword: true,
        passwordHash,
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(and(eq(users.id, targetId), eq(users.tokenVersion, target.tokenVersion)))
      .run();
    if (result.changes !== 1) conflict("用户凭证已被其他操作修改，请刷新后重试");
    tx.insert(auditLogs)
      .values({
        actorUserId: actor.id,
        entityType: "user",
        entityId: targetId,
        action: "account.password_reset",
        beforeJson: { tokenVersion: target.tokenVersion },
        afterJson: { tokenVersion: target.tokenVersion + 1 },
        source: "human",
      })
      .run();
    return { success: true as const };
  }, { behavior: "immediate" });
  clearAccountFailures(targetId);
  return updated;
}

export async function changeOwnPassword(userId: number, oldPassword: string, newPassword: string, address = "") {
  checkPasswordAttempts(userId, address);
  const db = getDb();
  const target = db.select().from(users).where(eq(users.id, userId)).limit(1).get();
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "用户不存在" });
  const check = await verifyPassword(oldPassword, target.passwordHash);
  if (!check.ok) {
    recordPasswordFailure(userId, address);
    throw new TRPCError({ code: "BAD_REQUEST", message: "原密码错误" });
  }
  clearAccountFailures(userId);
  if (oldPassword === newPassword) throw new TRPCError({ code: "BAD_REQUEST", message: "新密码不能与原密码相同" });
  const passwordHash = await hashPassword(newPassword);
  return db.transaction((tx) => {
    const result = tx
      .update(users)
      .set({
        mustChangePassword: false,
        passwordHash,
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(and(eq(users.id, userId), eq(users.tokenVersion, target.tokenVersion), eq(users.passwordHash, target.passwordHash)))
      .run();
    if (result.changes !== 1) conflict("账号凭证已被其他操作修改，请重新登录后再试");
    tx.insert(auditLogs)
      .values({
        actorUserId: userId,
        entityType: "user",
        entityId: userId,
        action: "account.password_changed",
        beforeJson: { tokenVersion: target.tokenVersion },
        afterJson: { tokenVersion: target.tokenVersion + 1 },
        source: "human",
      })
      .run();
    return { success: true as const };
  }, { behavior: "immediate" });
}
