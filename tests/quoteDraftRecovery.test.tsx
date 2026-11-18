// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearQuoteDraft, quoteDraftKey, readQuoteDraft, writeQuoteDraft, type QuoteLocalDraft } from "../src/lib/quoteDraft";

const now = Date.now();
function draft(): QuoteLocalDraft {
  return {
    version: 1, savedAt: now, priceBookHash: "test-price-book", title: "待保存报价", customerName: "测试客户", requestId: "test-request",
    builder: {
      discountPct: 95, generatedItemIds: [], estimate: null,
      items: [{ id: "manual-1", kind: "custom", name: "权限配置", note: "保留人工修改的交付说明", roleId: "developer", taxCategory: "service_6", days: 3.5, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null }],
      requirement: { text: "客户要求对接企业微信", completed: false, materials: [{ id: "file-1", name: "需求.md", text: "私有化部署并培训", status: "ready", requiresReview: false, truncated: false }] },
    },
  };
}
beforeEach(() => sessionStorage.clear());

describe("报价草稿恢复的数据边界", () => {
  it("恢复超过8000字的长需求和后台任务引用", () => {
    const value = draft();
    value.builder.requirement.text = "知识库需求".repeat(3000);
    value.builder.requirement.estimateJob = { requestId: "job-1", content: value.builder.requirement.text, priceBookId: 1 };
    writeQuoteDraft(sessionStorage, quoteDraftKey(7), value);
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(7), now)).toEqual(value);
  });
  it("恢复当前账号的需求原文、材料、人工修改和折扣", () => {
    const value = draft();
    expect(writeQuoteDraft(sessionStorage, quoteDraftKey(7), value)).toBe(true);
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(7), now)).toEqual(value);
  });

  it("账号切换不能读取另一个账号的草稿，未登录不读写", () => {
    writeQuoteDraft(sessionStorage, quoteDraftKey(7), draft());
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(8), now)).toBeNull();
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(undefined), now)).toBeNull();
    expect(writeQuoteDraft(sessionStorage, null, draft())).toBe(false);
    expect(quoteDraftKey(Number.NaN)).toBeNull();
  });

  it("损坏、伪造结构、超大或过期草稿不会阻塞页面", () => {
    const key = quoteDraftKey(7)!;
    for (const raw of ["{broken", JSON.stringify({ version: 1, builder: {} }), "x".repeat(500_001), JSON.stringify({ ...draft(), savedAt: now - 8 * 86_400_000 }), JSON.stringify({ ...draft(), savedAt: now + 120_000 })]) {
      sessionStorage.setItem(key, raw);
      expect(readQuoteDraft(sessionStorage, key, now)).toBeNull();
    }
  });

  it("允许恢复输入到一半的空名称，仍由正式报价校验阻止保存", () => {
    const value = draft();
    value.builder.items[0].name = "";
    writeQuoteDraft(sessionStorage, quoteDraftKey(7), value);
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(7), now)?.builder.items[0].name).toBe("");
  });

  it("存储容量不足时返回失败，不能误报已经暂存", () => {
    const storage = { setItem: vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); }) } as unknown as Storage;
    expect(writeQuoteDraft(storage, quoteDraftKey(7), draft())).toBe(false);
    const unavailable = { getItem: vi.fn(() => { throw new Error("denied"); }) } as unknown as Storage;
    expect(readQuoteDraft(unavailable, quoteDraftKey(7))).toBeNull();
  });

  it("保存成功只清除当前账号当前标签页的草稿", () => {
    writeQuoteDraft(sessionStorage, quoteDraftKey(7), draft());
    writeQuoteDraft(sessionStorage, quoteDraftKey(8), draft());
    clearQuoteDraft(sessionStorage, quoteDraftKey(7));
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(7), now)).toBeNull();
    expect(readQuoteDraft(sessionStorage, quoteDraftKey(8), now)).not.toBeNull();
  });
});
