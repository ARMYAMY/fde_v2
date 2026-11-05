import { createHash, scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../api/services/passwords";

describe("asynchronous password format compatibility", () => {
  it("verifies a preexisting synchronous scrypt record including an old short password", async () => {
    const salt = "0123456789abcdef0123456789abcdef";
    const stored = `scrypt:${salt}:${scryptSync("old4", salt, 64).toString("hex")}`;
    await expect(verifyPassword("old4", stored)).resolves.toEqual({ ok: true, needUpgrade: false });
    await expect(verifyPassword("wrong", stored)).resolves.toEqual({ ok: false, needUpgrade: false });
  });
  it("recognizes legacy SHA256 for one-time upgrade", async () => {
    const legacy = createHash("sha256").update("old4ai-fde-salt-2026").digest("hex");
    await expect(verifyPassword("old4", legacy)).resolves.toEqual({ ok: true, needUpgrade: true });
    await expect(verifyPassword("wrong", legacy)).resolves.toEqual({ ok: false, needUpgrade: false });
  });
  it("returns an asynchronous result in the existing storage format", async () => {
    const pending = hashPassword("fixture-long-password");
    expect(pending).toBeInstanceOf(Promise);
    const stored = await pending;
    expect(stored).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    await expect(verifyPassword("fixture-long-password", stored)).resolves.toEqual({ ok: true, needUpgrade: false });
  });
});
