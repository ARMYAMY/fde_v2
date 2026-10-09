import { describe, expect, it } from "vitest";
import { resolveFeatureFlag, resolveVisitAiAnalysisEnabled, validateAppSecret } from "./env";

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

describe("resolveVisitAiAnalysisEnabled", () => {
  it("fails closed in production when the flag is absent", () => {
    expect(resolveVisitAiAnalysisEnabled(undefined, true)).toBe(false);
    expect(resolveVisitAiAnalysisEnabled("true", true)).toBe(true);
  });

  it("keeps local development usable unless explicitly disabled", () => {
    expect(resolveVisitAiAnalysisEnabled(undefined, false)).toBe(true);
    expect(resolveVisitAiAnalysisEnabled("false", false)).toBe(false);
  });
});

describe("resolveFeatureFlag", () => {
  it("keeps unreleased features disabled by default in production", () => {
    expect(resolveFeatureFlag(undefined, true)).toBe(false);
    expect(resolveFeatureFlag("true", true)).toBe(true);
  });

  it("keeps local development available unless explicitly disabled", () => {
    expect(resolveFeatureFlag(undefined, false)).toBe(true);
    expect(resolveFeatureFlag("false", false)).toBe(false);
  });
});
