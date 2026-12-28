import { TRPCError } from "@trpc/server";
import { recoveryAccount, recoveryAvailable, commitRecovery, matchRecovery } from "@db/repositories/identity/recovery";
import { passwordRoute } from "../../../domain/identity/passwordRecovery";
import { generateRecoveryCode, recoveryDigest } from "../../core/security/recoveryCode";
import { hashPassword, verifyPassword } from "../../core/security/passwords";
import { checkPasswordAttempts, recordPasswordFailure, clearAccountFailures,
  checkRegisterAttempts, recordRegisterAttempt } from "../../services/passwordAttempts";

function invalid(): never {
  throw new TRPCError({ code: "BAD_REQUEST", message: "无法找回，请核对用户名和恢复码，或联系管理员。" });
}
function unavailable(): never {
  throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "恢复码暂不可用，请使用管理员协助找回。" });
}
export function recoveryStatus(id: number) {
  if (!recoveryAvailable()) return { available: false, active: false };
  const account = recoveryAccount(id);
  if (!account || passwordRoute(account) !== "local") return { available: false, active: false };
  return { available: true, active: !!account.digest };
}

export async function manageRecovery(id: number, address: string, password: string, action: "issue" | "revoke") {
  if (!recoveryAvailable()) unavailable();
  checkPasswordAttempts(id, address);
  const account = recoveryAccount(id);
  if (!account || passwordRoute(account) !== "local") invalid();
  if (!(await verifyPassword(password, account.passwordHash)).ok) {
    recordPasswordFailure(id, address);
    throw new TRPCError({ code: "BAD_REQUEST", message: "当前密码不正确" });
  }
  clearAccountFailures(id);
  const code = action === "issue" ? generateRecoveryCode() : null;
  if (!commitRecovery(account, code ? { kind: "issue", digest: recoveryDigest(code) } : { kind: "revoke" }))
    throw new TRPCError({ code: "CONFLICT", message: "账号或恢复码已变化，请刷新后重试" });
  return { code };
}

export async function recoverLocalPassword(address: string, input: {
  username: string; code: string; newPassword: string;
}) {
  // Separate from sign-in and registration counters. Never lock a user by submitting their name.
  const key = "recovery/" + (address || "unknown");
  try { checkRegisterAttempts(key); }
  catch (error) {
    if (!(error instanceof TRPCError) || error.code !== "TOO_MANY_REQUESTS") throw error;
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "恢复请求过于频繁，请五分钟后再试" });
  }
  recordRegisterAttempt(key);
  if (!recoveryAvailable()) unavailable();
  const account = matchRecovery(input.username, recoveryDigest(input.code));
  if (!account || passwordRoute(account) !== "local") invalid();
  if ((await verifyPassword(input.newPassword, account.passwordHash)).ok) invalid();
  const hash = await hashPassword(input.newPassword);
  if (!commitRecovery(account, { kind: "use", hash })) invalid();
  clearAccountFailures(account.id);
  return { success: true as const };
}
