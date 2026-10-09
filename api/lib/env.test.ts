import { describe, expect, it } from "vitest";
import { validateAppSecret } from "./env";

describe("validateAppSecret", () => {
  it("rejects missing, short and historical defaults", () => {
    expect(() => validateAppSecret(undefined)).toThrow("required");
    expect(() => validateAppSecret("short-secret")).toThrow("at least 32 bytes");
    expect(() => validateAppSecret("fde-training-secret-2026-extra-value")).toThrow(
      "forbidden historical default"
    );
  });

  it("accepts an explicit strong secret", () => {
    const secret = "test-only-random-secret-value-123456789";
    expect(validateAppSecret(secret)).toBe(secret);
  });
});
