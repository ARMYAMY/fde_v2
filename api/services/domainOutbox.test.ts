import { describe, expect, it } from "vitest";
import { retryDelayMs } from "./domainOutbox";

describe("outbox retry backoff", () => {
  it("uses exponential backoff and caps the delay", () => {
    expect(retryDelayMs(1)).toBe(5_000);
    expect(retryDelayMs(2)).toBe(10_000);
    expect(retryDelayMs(3)).toBe(20_000);
    expect(retryDelayMs(20)).toBe(15 * 60_000);
  });
});
