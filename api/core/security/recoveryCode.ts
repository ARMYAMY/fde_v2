import { createHash, randomBytes } from "node:crypto";

export function generateRecoveryCode() {
  return randomBytes(20).toString("hex").match(/.{5}/g)!.join("-");
}

export function recoveryDigest(value: string) {
  return createHash("sha256").update(value.replace(/[ -]/g, "").toLowerCase()).digest("hex");
}
