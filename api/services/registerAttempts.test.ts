import { describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const sqlite = new Database(":memory:");
  return { ...actual, getSqliteClient: () => sqlite };
});

import { checkRegisterAttempts, recordRegisterAttempt } from "./passwordAttempts";

describe("注册限流（passwordAttempts 扩展）", () => {
  it("同一来源地址 5 分钟内第 6 次提交被 429 拒绝", () => {
    const address = "192.0.2.10";
    expect(() => checkRegisterAttempts(address)).not.toThrow();
    for (let i = 0; i < 5; i++) recordRegisterAttempt(address);
    expect(() => checkRegisterAttempts(address)).toThrowError(/过于频繁/);
  });

  it("不同地址互不影响；空地址不计数", () => {
    const a = "192.0.2.11";
    const b = "192.0.2.12";
    for (let i = 0; i < 5; i++) recordRegisterAttempt(a);
    expect(() => checkRegisterAttempts(b)).not.toThrow();
    expect(() => checkRegisterAttempts("")).not.toThrow();
  });
});
