import { createHmac } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { getAppSecretBytes } from "../../lib/env";

const TOKEN_TTL_SECONDS = 7 * 24 * 3600;

export type VerifiedAccessToken = {
  userId: number;
  tokenVersion: number;
  passwordChangeOnly?: true;
};

export async function issueAccessToken(
  userId: number,
  tokenVersion: number,
  passwordChangeOnly = false
): Promise<string> {
  // The dedicated key also makes these credentials invalid on pre-upgrade servers.
  const signingKey = passwordChangeOnly ? passwordChangeKey() : getAppSecretBytes();
  const token = await new SignJWT({ tv: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(passwordChangeOnly ? "15m" : `${TOKEN_TTL_SECONDS}s`)
    .sign(signingKey);
  return passwordChangeOnly ? `pwd.${token}` : token;
}

function passwordChangeKey() {
  return createHmac("sha256", getAppSecretBytes()).update("fde/password-change/v1").digest();
}

export async function verifyAccessToken(token: string, allowPasswordChange = false): Promise<VerifiedAccessToken | null> {
  try {
    const limited = token.startsWith("pwd.");
    if (limited && !allowPasswordChange) return null;
    const { payload } = await jwtVerify(limited ? token.slice(4) : token, limited ? passwordChangeKey() : getAppSecretBytes(), {
      algorithms: ["HS256"],
    });
    const userId = Number(payload.sub);
    const tokenVersion = Number(payload.tv ?? -1);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(tokenVersion) || tokenVersion < 0) {
      return null;
    }
    return limited ? { userId, tokenVersion, passwordChangeOnly: true } : { userId, tokenVersion };
  } catch {
    return null;
  }
}
