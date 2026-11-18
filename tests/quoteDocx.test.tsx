import { describe, expect, it } from "vitest";
import type { QuoteBreakdown } from "@contracts/quote";
import { buildQuoteDocx } from "@/components/quote/quoteDocx";

/** 读取 STORE 方式 ZIP 的指定条目（不需要引入解压库）。 */
function readEntry(buffer: ArrayBuffer, name: string): string | null {
  const bytes = new Uint8Array(buffer);
  const u16 = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8);
  const u32 = (offset: number) => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  let offset = 0;
  while (offset + 30 <= bytes.length && u32(offset) === 0x04034b50) {
    const method = u16(offset + 8);
    const compressedSize = u32(offset + 18);
    const nameLength = u16(offset + 26);
    const extraLength = u16(offset + 28);
    const nameStart = offset + 30;
    const entryName = new TextDecoder().decode(bytes.slice(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    if (entryName === name && method === 0) return new TextDecoder().decode(bytes.slice(dataStart, dataStart + compressedSize));
    offset = dataStart + compressedSize;
  }
  return null;
}

const breakdown = {
  config: { mode: "project", taxMode: "exclusive" },
  mode: "project",
  priceBookVersion: 2,
  lines: [
    { key: "line-1", label: "项目管理与全过程协调", category: "labor", quantity: 10, unitPrice: 1000, amountCents: 1000000, informational: false, explanation: "按项目计划交付" },
    { key: "line-2", label: "私有化部署服务器", category: "hardware", quantity: 2, unitPrice: 50000, amountCents: 100000, informational: false, explanation: "" },
    { key: "line-3", label: "税费", category: "tax", quantity: 1, unitPrice: 66000, amountCents: 66000, informational: false, explanation: "" },
  ],
  totals: {
    recurringGrossCents: 0,
    oneTimeGrossCents: 1100000,
    subtotalCents: 1100000,
    termDiscountCents: 0,
    volumeDiscountCents: 0,
    manualDiscountCents: 0,
    discountCents: 0,
    taxCents: 66000,
    totalCents: 1166000,
    currency: "CNY",
  },
  flags: { requiresApproval: false, costUnknown: false, approvalThresholdPercent: 20, maxManualDiscountPercent: 10, requiresApprovalFromDiscount: false, belowRedline: false, redlineBreaches: [] },
  warnings: [],
} as unknown as QuoteBreakdown;

const quote = {
  quoteNo: "SZKT-20261118-0001",
  title: "动物医院一体化信息系统",
  customerName: "浙江大学动物医院",
  ownerName: "严老师",
  createdAt: "2026-11-18T10:00:00.000Z",
};

describe("报价单 Word 导出", () => {
  it("生成包含客户可见明细、合计与条款的 docx", async () => {
    const blob = buildQuoteDocx(quote, { revisionNo: 0, priceBookVersion: 2, breakdownJson: breakdown }, {
      deliveryScope: "分三个阶段交付并完成现场验收",
      paymentTerms: "验收后 30 天内付款",
      showLineExplanations: true,
    }, "value_pack");
    expect(blob.type).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(blob.size).toBeGreaterThan(1000);
    const xml = readEntry(await blob.arrayBuffer(), "word/document.xml");
    expect(xml).toBeTruthy();
    expect(xml).toContain("报价单");
    expect(xml).toContain("浙江大学动物医院");
    expect(xml).toContain("项目管理与全过程协调");
    expect(xml).toContain("私有化部署服务器");
    expect(xml).toContain("¥11,660.00");
    expect(xml).toContain("人民币大写");
    expect(xml).toContain("分三个阶段交付并完成现场验收");
    // 内部成本/毛利字段不能进入客户单据。
    expect(xml).not.toContain("采购金额");
    expect(xml).not.toContain("毛利");
  });

  it("没有版本快照时拒绝生成", () => {
    expect(() => buildQuoteDocx(quote, null, null, "value_pack")).toThrow("尚未生成明细");
  });
});
