import { expect, it, vi } from "vitest";
import { checkPasswordAttempts, clearAccountFailures, recordPasswordFailure, sourceAddress } from "./passwordAttempts";

it("isolates one account at a shared address, then allows recovery", () => {
  vi.useFakeTimers();
  try {
    for (let n = 0; n < 8; n++) recordPasswordFailure(101, "192.0.2.10");
    expect(() => checkPasswordAttempts(101, "192.0.2.11")).toThrow("五分钟");
    expect(() => checkPasswordAttempts(102, "192.0.2.10")).not.toThrow();
    for (let n = 0; n < 112; n++) recordPasswordFailure(undefined, "192.0.2.10");
    clearAccountFailures(101);
    expect(() => checkPasswordAttempts(101, "192.0.2.10")).toThrow("五分钟");
    vi.advanceTimersByTime(300_001);
    expect(() => checkPasswordAttempts(101, "192.0.2.10")).not.toThrow();
  } finally { vi.useRealTimers(); }
});
it("uses the actual peer unless the immediate proxy is local", () => {
  expect(sourceAddress("192.0.2.15", "192.0.2.1")).toBe("192.0.2.15");
  expect(sourceAddress("127.0.0.1", "untrusted, 192.0.2.1")).toBe("192.0.2.1");
  expect(sourceAddress("127.0.0.1", "invalid")).toBe("127.0.0.1");
});
