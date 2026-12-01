import { loginStatusRejection } from "../../../domain/identity/login";
import {
  findLoginAccount,
  recordLoginAttempt,
  upgradeLoginPasswordHash,
} from "@db/repositories/identity/loginRepository";
import { issueAccessToken } from "../../core/security/authToken";
import {
  checkPasswordAttempts,
  clearAccountFailures,
  recordPasswordFailure,
} from "../../services/passwordAttempts";
import { hashPassword, verifyPassword } from "../../core/security/passwords";

/** A business rejection; the HTTP adapter keeps the existing error protocol. */
export class LoginRejectedError extends Error {}

export async function loginWithPassword(
  input: { username: string; password: string },
  address: string
) {
  const account = await findLoginAccount(input.username);
  checkPasswordAttempts(account?.id, address);
  const fail = async (message: string): Promise<never> => {
    await recordLoginAttempt({
      userId: account?.id ?? null,
      username: input.username,
      ip: address,
      success: 0,
    });
    throw new LoginRejectedError(message);
  };

  if (!account) {
    recordPasswordFailure(undefined, address);
    return fail("用户名或密码错误");
  }
  const check = await verifyPassword(input.password, account.passwordHash);
  if (!check.ok) {
    recordPasswordFailure(account.id, address);
    return fail("用户名或密码错误");
  }
  const rejection = loginStatusRejection(account.status);
  if (rejection) return fail(rejection);

  if (check.needUpgrade) {
    await upgradeLoginPasswordHash(
      account.id,
      account.passwordHash,
      await hashPassword(input.password)
    );
  }

  await recordLoginAttempt({
    userId: account.id,
    username: account.username,
    ip: address,
    success: 1,
  });
  clearAccountFailures(account.id);
  const passwordChangeOnly = account.mustChangePassword || input.password === "1234";
  const token = await issueAccessToken(account.id, account.tokenVersion, passwordChangeOnly);
  return {
    token,
    user: {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      realName: account.realName,
      source: account.source,
      role: account.role,
      passwordChangeOnly,
    },
  };
}
