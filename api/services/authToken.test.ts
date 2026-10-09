import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  process.env.APP_SECRET = "test-only-auth-token-secret-value-123456789";
});

describe("access tokens", () => {
  it("round-trips the user id and token version", async () => {
    const { issueAccessToken, verifyAccessToken } = await import("./authToken");
    const token = await issueAccessToken(42, 7);
    await expect(verifyAccessToken(token)).resolves.toEqual({ userId: 42, tokenVersion: 7 });
  });

  it("rejects a malformed token", async () => {
    const { verifyAccessToken } = await import("./authToken");
    await expect(verifyAccessToken("not-a-token")).resolves.toBeNull();
  });
});
