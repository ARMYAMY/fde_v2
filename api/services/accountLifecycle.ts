import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { auditLogs, users } from "@db/schema";
import { getDb } from "../queries/connection";
import { hashPassword, verifyPassword } from "./passwords";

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
  });
}

export function changeAccountRole(actor: AccountActor, targetId: number, role: "admin" | "user") {
  const db = getDb();
  return db.transaction((tx) => {
    const target = getTargetOrThrow(tx, targetId);
    if (target.role === role) return { success: true as const, role };
    if (actor.id === targetId && role === "user") {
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
  });
}

export async function resetAccountPassword(actor: AccountActor, targetId: number, newPassword: string) {
  if (newPassword.length < 10 || newPassword.length > 100) throw new TRPCError({ code: "BAD_REQUEST", message: "新密码长度须为10至100个字符" });
  const db = getDb();
  const before = db.select().from(users).where(eq(users.id, targetId)).get();
  if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "用户不存在" });
  const passwordHash = await hashPassword(newPassword);
  return db.transaction((tx) => {
    const target = getTargetOrThrow(tx, targetId);
    if (target.tokenVersion !== before.tokenVersion || target.passwordHash !== before.passwordHash) conflict("用户凭证已被其他操作修改，请刷新后重试");
    const result = tx
      .update(users)
      .set({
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
  });
}

export async function changeOwnPassword(userId: number, oldPassword: string, newPassword: string) {
  if (newPassword.length < 10 || newPassword.length > 100 || oldPassword.length > 100) throw new TRPCError({ code: "BAD_REQUEST", message: "新密码长度须为10至100个字符" });
  const db = getDb();
  const before = db.select().from(users).where(eq(users.id, userId)).get();
  if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "用户不存在" });
  const check = await verifyPassword(oldPassword, before.passwordHash);
  if (!check.ok) throw new TRPCError({ code: "BAD_REQUEST", message: "原密码错误" });
  const passwordHash = await hashPassword(newPassword);
  return db.transaction((tx) => {
    const target = getTargetOrThrow(tx, userId);
    if (target.tokenVersion !== before.tokenVersion || target.passwordHash !== before.passwordHash || target.status !== "approved") conflict("账号凭证已被其他操作修改，请重新登录后再试");
    const result = tx
      .update(users)
      .set({
        passwordHash,
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(and(eq(users.id, userId), eq(users.tokenVersion, target.tokenVersion)))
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
  });
}
