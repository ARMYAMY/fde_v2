import { describe, expect, it } from "vitest";
import type { QuoteBreakdown, QuoteConfig } from "@contracts/quote";
import {
  AMOUNT_BANDS,
  amountBandOf,
  chunkSnapshotBody,
  customerAliasOf,
  renderQuoteContractSnapshot,
  renderQuoteRevisionSnapshot,
  scrubForContext,
} from "./openjiuwenKbSanitizer";

const CREATED = new Date("2026-11-10T02:00:00Z");
const UPDATED = new Date("2026-11-12T08:30:00Z");

const config: QuoteConfig = {
  mode: "project",
  phases: [
    { name: "需求调研", days: 6 },
    { name: "系统开发", days: 14 },
  ],
  expenses: [],
  taxMode: "inclusive",
  manualDiscountPercent: 5,
} as unknown as QuoteConfig;

const breakdown = {
  pricingVersion: "quote-pricing-v2",
  mode: "project",
  priceBookVersion: 3,
  config,
  // 对客条目带内部说明：必须被剥离。
  lines: [
    {
      key: "service-design",
      label: "需求调研与方案设计",
      category: "service",
      quantity: 12,
      unitPrice: 1_000_000,
      amountCents: 12_000_000,
      informational: false,
      explanation: "客户可见：现场访谈与方案评审",
      internalExplanation: "内部口径：人天成本 6 万，毛利率 50%，跌破红线",
      ruleRef: "service.day",
    },
  ],
  totals: {
    recurringGrossCents: 0,
    oneTimeGrossCents: 12_000_000,
    subtotalCents: 12_000_000,
    termDiscountCents: 0,
    volumeDiscountCents: 0,
    manualDiscountCents: 0,
    discountCents: 0,
    taxCents: 679_200,
    totalCents: 12_679_200,
    currency: "CNY",
  },
  // 内部成本/毛利：硬红线，永不出域、也不该出现在正文。
  projectSummary: {
    laborCents: 6_000_000,
    expenseCents: 400_000,
    overheadCents: 100_000,
    internalCostCents: 6_500_000,
    missingCostRates: false,
    surchargeCents: 44_000,
    rebateCents: 0,
    marginCents: 6_135_200,
    marginPercent: 48.6,
    belowMarginFloor: true,
    softwareMarginPercent: 48.6,
    hardwareMarginPercent: null,
    softwareFloorPercent: 35,
    hardwareFloorPercent: 12,
    redlineBreaches: [],
  },
  flags: {
    requiresApproval: true,
    costUnknown: false,
    approvalThresholdPercent: 10,
    maxManualDiscountPercent: 30,
    requiresApprovalFromDiscount: true,
    belowRedline: true,
    redlineBreaches: [],
  },
  warnings: [],
} as unknown as QuoteBreakdown;

const quote = {
  id: 7,
  quoteNo: "SZKT-20261116-0007",
  title: "某银行智能客服 POC",
  customerName: "某某银行股份有限公司",
  customerGroupId: 3,
  status: "sent",
  currency: "CNY",
  presentationJson: {
    validUntil: "2026-12-31",
    contactName: "张三",
    contactPhone: "13800138000",
    contactEmail: "zhangsan@bank.com",
    ownerPhone: "13900139000",
    ownerEmail: "owner@fde.com",
    paymentTerms: "预付 50%，验收后付 50%",
    deliveryScope: "POC 三个场景",
    notes: "联系人邮箱 zhangsan@bank.com / 电话 13800138000",
    showLineExplanations: false,
  },
  updatedAt: UPDATED,
} as const;

const revision = {
  revisionNo: 2,
  changeNote: "补充培训与压测，联系人张三 13800138000",
  inputJson: config,
  breakdownJson: breakdown,
  totalCents: 12_679_200,
  contentHash: "hash-v2",
  createdAt: CREATED,
} as const;

/** 任何一份出域文本都不允许出现的内部口径/敏感值。 */
function expectClean(body: string) {
  const forbidden = [
    "internalExplanation",
    "内部口径",
    "internalCost",
    "marginPercent",
    "毛利率",
    "belowMarginFloor",
    "redlineBreaches",
    "approvalThresholdPercent",
    "6500000",
    "6135200",
    "12679200",
    "13800138000",
    "13900139000",
    "zhangsan@bank.com",
    "owner@fde.com",
    "SZKT-20261116-0007",
    "某某银行股份有限公司",
  ];
  for (const token of forbidden) expect(body).not.toContain(token);
}

describe("openjiuwen KB 写入侧脱敏", () => {
  it("报价快照不含成本/毛利/内部说明/客户 PII/精确金额/单号，只保留金额档", () => {
    const snapshot = renderQuoteRevisionSnapshot({ kind: "quote_revision", quote: { ...quote }, revision: { ...revision } });
    expectClean(snapshot.body);
    expect(snapshot.body).toContain(snapshot.customerAlias);
    expect(snapshot.body).toContain("10–30 万");
    expect(snapshot.body).toContain("客户可见：现场访谈与方案评审");
    expect(snapshot.body).toContain("触发审批：是");
    // 内部库 metadata 仍保留真实客户与单号，供过滤与界面展示。
    expect(snapshot.customerName).toBe("某某银行股份有限公司");
    expect(snapshot.quoteNo).toBe("SZKT-20261116-0007");
    expect(snapshot.amountBandLabel).toBe("10–30 万");
    expect(snapshot.docKey).toBe("quote_revision:7:2");
    expect(snapshot.metadata).toMatchObject({ kind: "quote_revision", quoteId: 7, revisionNo: 2, amountBand: "10–30 万" });
  });

  it("客户名换成稳定别名：同一客户稳定、不同客户不同", () => {
    const a1 = customerAliasOf("某某银行股份有限公司");
    const a2 = customerAliasOf(" 某某银行股份有限公司 ");
    const b = customerAliasOf("某某制造集团");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1).toMatch(/^客户-[0-9a-f]{6}$/);
  });

  it("合同快照不含法务条款全文与金额，签署口径注明以线下为准", () => {
    const snapshot = renderQuoteContractSnapshot({
      kind: "quote_contract",
      contract: {
        id: 9,
        contractNo: "CT-20261112-0009",
        quoteId: 7,
        quoteNo: "SZKT-20261116-0007",
        revisionNo: 2,
        title: "某银行智能客服 POC",
        customerName: "某某银行股份有限公司",
        customerGroupId: 3,
        status: "signed",
        statusNote: "客户已盖章，回寄本周到，联系人 张三 13800138000",
        updatedAt: UPDATED,
      },
      amountCents: 12_679_200,
    });
    expectClean(snapshot.body);
    expect(snapshot.body).toContain("已签署");
    expect(snapshot.body).toContain("签署证据以线下签署文件为准");
    expect(snapshot.body).toContain(snapshot.customerAlias);
    expect(snapshot.docKey).toBe("quote_contract:9");
    expect(snapshot.customerName).toBe("某某银行股份有限公司");
  });

  it("金额档按区间归档，边界不越档", () => {
    expect(amountBandOf(0).label).toBe("10 万以下");
    expect(amountBandOf(9_999_999).label).toBe("10 万以下");
    expect(amountBandOf(10_000_000).label).toBe("10–30 万");
    expect(amountBandOf(29_999_999).label).toBe("10–30 万");
    expect(amountBandOf(30_000_000).label).toBe("30–60 万");
    expect(amountBandOf(99_999_999).label).toBe("60–100 万");
    expect(amountBandOf(500_000_000).label).toBe(AMOUNT_BANDS[AMOUNT_BANDS.length - 1]!.label);
    expect(amountBandOf(null).label).toBe("10 万以下");
  });

  it("切块按上限合并，超长段落硬切且不丢内容", () => {
    const body = ["# 标题", "", "第一段说明", "", "第二段说明", "", "很长的段落".repeat(400)].join("\n");
    const chunks = chunkSnapshotBody(body, 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(chunk => chunk.length <= 200)).toBe(true);
    expect(chunks.join("")).toContain("# 标题");
    expect(chunks.join("")).toContain("第二段说明");
  });

  it("出域兜底把客户名/单号/联系方式全部替换", () => {
    const text = scrubForContext(
      "客户 某某银行股份有限公司 的报价 SZKT-20261116-0007 联系人 13800138000 zhangsan@bank.com",
      customerAliasOf("某某银行股份有限公司"),
      "某某银行股份有限公司"
    );
    expect(text).not.toContain("某某银行股份有限公司");
    expect(text).not.toContain("SZKT-20261116-0007");
    expect(text).not.toContain("13800138000");
    expect(text).not.toContain("zhangsan@bank.com");
    expect(text).toContain("【联系方式已隐去】");
  });
});
