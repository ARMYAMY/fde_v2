import { describe, expect, it } from "vitest";
import { sanitizeMemoryText } from "./openjiuwenMemoryEntry";
import { customerAliasOf } from "./openjiuwenKbSanitizer";

const alias = customerAliasOf("上海演示客户");

describe("记忆条目脱敏", () => {
  it("去掉内部术语分句，并对客户名、单号、联系方式打码", () => {
    const text = sanitizeMemoryText(
      "上海演示客户确认采购培训服务；内部成本 8 万元，毛利 42%；联系人 13800001111，邮箱 buyer@example.com；报价单号 SZKT-2026-0011 已发送。",
      alias,
      "上海演示客户",
      200,
    );
    expect(text).toBeTruthy();
    expect(text).not.toContain("上海演示客户");
    expect(text).not.toContain("内部成本");
    expect(text).not.toContain("毛利");
    expect(text).not.toContain("13800001111");
    expect(text).not.toContain("buyer@example.com");
    expect(text).not.toContain("SZKT-2026-0011");
    expect(text).toContain(alias);
  });

  it("全部命中内部术语时返回 null，不输出原文", () => {
    expect(sanitizeMemoryText("内部成本 8 万，毛利 42%", alias, null, 100)).toBeNull();
  });

  it("空文本返回 null 且截断长度", () => {
    expect(sanitizeMemoryText("   ", alias, null, 100)).toBeNull();
    expect(sanitizeMemoryText("交付范围为培训服务，".repeat(30), alias, null, 40)?.length ?? 0).toBeLessThanOrEqual(40);
  });
});
