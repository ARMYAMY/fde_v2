import { describe, expect, it } from "vitest";
import { formatCents } from "../src/lib/quote";

describe("报价金额的精确展示", () => {
  it("保持整元、分、负差额和千分位可读", () => {
    expect(formatCents(0)).toBe("¥0");
    expect(formatCents(120010)).toBe("¥1,200.1");
    expect(formatCents(120001)).toBe("¥1,200.01");
    expect(formatCents(-120001)).toBe("¥-1,200.01");
  });
  it("安全整数边界仍保留最后一分", () => {
    expect(formatCents(Number.MAX_SAFE_INTEGER)).toBe("¥90,071,992,547,409.91");
    expect(formatCents(-Number.MAX_SAFE_INTEGER)).toBe("¥-90,071,992,547,409.91");
  });
  it("无效金额不显示伪造的零金额", () => {
    expect(formatCents(Number.NaN)).toBe("—");
    expect(formatCents(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatCents(Number.MAX_SAFE_INTEGER + 1)).toBe("—");
  });
});
