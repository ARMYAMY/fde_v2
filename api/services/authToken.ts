import { jwtVerify, SignJWT } from "jose";
import { getAppSecretBytes } from "../lib/env";

const TOKEN_TTL_SECONDS = 7 * 24 * 3600;

export type VerifiedAccessToken = {
  userId: number;
  tokenVersion: number;
};

export async function issueAccessToken(
  userId: number,
  tokenVersion: number
): Promise<string> {
  return new SignJWT({ tv: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(getAppSecretBytes());
}

export async function verifyAccessToken(token: string): Promise<VerifiedAccessToken | null> {
  try {
    const { payload } = await jwtVerify(token, getAppSecretBytes(), {
      algorithms: ["HS256"],
    });
    const userId = Number(payload.sub);
    const tokenVersion = Number(payload.tv ?? -1);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(tokenVersion) || tokenVersion < 0) {
      return null;
    }
    return { userId, tokenVersion };
  } catch {
    return null;
  }
}
