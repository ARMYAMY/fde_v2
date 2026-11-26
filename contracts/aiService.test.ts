import { describe, expect, it } from "vitest";
import { configInputSchema } from "./aiService";

const base = { expectedVersion: 0 };

describe("aiService config baseUrl 校验", () => {
  it("接受 http(s) 地址", () => {
    expect(configInputSchema.safeParse({ ...base, baseUrl: "https://token.example.com/api" }).success).toBe(true);
    expect(configInputSchema.safeParse({ ...base, baseUrl: "http://127.0.0.1:8080/v1" }).success).toBe(true);
  });

  it("拒绝非 http(s) 协议，避免把 Bearer Key 发往任意协议", () => {
    for (const baseUrl of ["ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "//evil.example.com"]) {
      expect(configInputSchema.safeParse({ ...base, baseUrl }).success, baseUrl).toBe(false);
    }
  });

  it("允许空串表示清除自定义地址", () => {
    expect(configInputSchema.safeParse({ ...base, baseUrl: "" }).success).toBe(true);
  });
});
