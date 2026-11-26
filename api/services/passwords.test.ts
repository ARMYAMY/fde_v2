import { describe, expect, it } from "vitest";
import { hashPassword, hashPasswordSync, verifyPassword, verifyPasswordSync } from "./passwords";
import { createHash } from "node:crypto";

describe("passwords (async libuv offloading & sync fallback)", () => {
  const password = "SuperSecretPassword2026!";

  it("hashes and verifies password asynchronously without blocking", async () => {
    const hash = await hashPassword(password);
    expect(hash).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);

    const valid = await verifyPassword(password, hash);
    expect(valid).toEqual({ ok: true, needUpgrade: false });

    const invalid = await verifyPassword("WrongPassword123", hash);
    expect(invalid).toEqual({ ok: false, needUpgrade: false });
  });

  it("supports synchronous hashing and verification for test fixtures", () => {
    const hash = hashPasswordSync(password);
    expect(hash).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);

    const valid = verifyPasswordSync(password, hash);
    expect(valid).toEqual({ ok: true, needUpgrade: false });

    const invalid = verifyPasswordSync("WrongPassword123", hash);
    expect(invalid).toEqual({ ok: false, needUpgrade: false });
  });

  it("detects legacy sha256 hash and flags needUpgrade", async () => {
    const legacyHash = createHash("sha256").update(password + "ai-fde-salt-2026").digest("hex");
    const check = await verifyPassword(password, legacyHash);
    expect(check).toEqual({ ok: true, needUpgrade: true });

    const wrongCheck = await verifyPassword("WrongPassword", legacyHash);
    expect(wrongCheck).toEqual({ ok: false, needUpgrade: false });
  });
});
