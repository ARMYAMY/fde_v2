// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { legacyQuoteDraftKey, listQuoteDrafts, quoteDraftIndexKey, quoteDraftKey, readQuoteDraft, removeQuoteDraft, writeQuoteDraft, type QuoteLocalDraft } from "../src/lib/quoteDraft";
import { legacyQuoteEstimateJobKey, writeEstimateJobRef } from "../src/lib/quoteEstimateJob";

const now = Date.now();
function draft(draftId = "draft-a", patch: Partial<QuoteLocalDraft> = {}): QuoteLocalDraft {
  return {
    version: 2, draftId, savedAt: now, priceBookHash: "test-price-book", title: "待保存报价", customerName: "测试客户", requestId: "test-request",
    builder: {
      discountPct: 95, generatedItemIds: [], estimate: null,
      items: [{ id: "manual-1", kind: "custom", name: "权限配置", note: "保留人工修改的交付说明", roleId: "developer", taxCategory: "service_6", days: 3.5, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null }],
      requirement: { text: "客户要求对接企业微信", completed: false, materials: [{ id: "file-1", name: "需求.md", text: "私有化部署并培训", status: "ready", requiresReview: false, truncated: false }] },
    },
    ...patch,
  };
}
beforeEach(() => sessionStorage.clear());

describe("多份未保存报价的本地注册表", () => {
  it("恢复超过8000字的长需求、材料、后台任务引用和人工修改", () => {
    const value = draft();
    value.builder.requirement.text = "知识库需求".repeat(3000);
    value.builder.requirement.estimateJob = { requestId: "job-1", content: value.builder.requirement.text, priceBookId: 1 };
    expect(writeQuoteDraft(sessionStorage, 7, value)).toBe(true);
    expect(readQuoteDraft(sessionStorage, 7, "draft-a", now)).toEqual(value);
    expect(listQuoteDrafts(sessionStorage, 7, now)).toEqual([value]);
  });

  it("账号切换不能读取另一个账号的草稿，未登录不读写", () => {
    writeQuoteDraft(sessionStorage, 7, draft());
    expect(readQuoteDraft(sessionStorage, 8, "draft-a", now)).toBeNull();
    expect(readQuoteDraft(sessionStorage, undefined, "draft-a", now)).toBeNull();
    expect(listQuoteDrafts(sessionStorage, 8, now)).toEqual([]);
    expect(writeQuoteDraft(sessionStorage, undefined, draft())).toBe(false);
    expect(quoteDraftKey(Number.NaN, "draft-a")).toBeNull();
    expect(quoteDraftKey(7, "含冒号:非法")).toBeNull();
  });

  it("损坏、伪造结构、超大、过期或未来草稿不会阻塞页面", () => {
    const key = quoteDraftKey(7, "draft-a")!;
    for (const raw of ["{broken", JSON.stringify({ version: 2, builder: {} }), "x".repeat(500_001), JSON.stringify({ ...draft(), savedAt: now - 8 * 86_400_000 }), JSON.stringify({ ...draft(), savedAt: now + 120_000 }), JSON.stringify({ ...draft(), draftId: "draft-b" })]) {
      sessionStorage.setItem(key, raw);
      expect(readQuoteDraft(sessionStorage, 7, "draft-a", now)).toBeNull();
    }
    expect(listQuoteDrafts(sessionStorage, 7, now)).toEqual([]);
  });

  it("允许恢复输入到一半的空名称，仍由正式报价校验阻止保存", () => {
    const value = draft();
    value.builder.items[0].name = "";
    writeQuoteDraft(sessionStorage, 7, value);
    expect(readQuoteDraft(sessionStorage, 7, "draft-a", now)?.builder.items[0].name).toBe("");
  });

  it("存储容量不足时返回失败，不能误报已经暂存", () => {
    const storage = { setItem: vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); }) } as unknown as Storage;
    expect(writeQuoteDraft(storage, 7, draft())).toBe(false);
    const unavailable = { getItem: vi.fn(() => { throw new Error("denied"); }) } as unknown as Storage;
    expect(readQuoteDraft(unavailable, 7, "draft-a")).toBeNull();
  });

  it("多份草稿按更新时间排列，最多保留五份，移除一份不影响其它草稿", () => {
    for (let index = 0; index < 6; index += 1) {
      writeQuoteDraft(sessionStorage, 7, draft(`draft-${index}`, { savedAt: now + index }));
    }
    const listed = listQuoteDrafts(sessionStorage, 7, now);
    expect(listed.map(value => value.draftId)).toEqual(["draft-5", "draft-4", "draft-3", "draft-2", "draft-1"]);
    expect(readQuoteDraft(sessionStorage, 7, "draft-0", now)).toBeNull();
    writeEstimateJobRef("fde:quote-estimate:7:#/quotes/builder:draft-4", { requestId: "job-4", content: "需求", priceBookId: 7 });
    sessionStorage.setItem("fde:quote-input:v1:7:#/quotes/builder:builder:draft-4:hash", JSON.stringify({ at: now, value: { items: [] } }));
    removeQuoteDraft(sessionStorage, 7, "draft-4");
    expect(readQuoteDraft(sessionStorage, 7, "draft-4", now)).toBeNull();
    expect(listQuoteDrafts(sessionStorage, 7, now).map(value => value.draftId)).toEqual(["draft-5", "draft-3", "draft-2", "draft-1"]);
    expect(sessionStorage.getItem("fde:quote-estimate:7:#/quotes/builder:draft-4")).toBeNull();
    expect(sessionStorage.getItem("fde:quote-input:v1:7:#/quotes/builder:builder:draft-4:hash")).toBeNull();
  });

  it("迁移旧版单草稿，并把旧估算指针接回同一份草稿", () => {
    const legacy = {
      version: 1, savedAt: now, priceBookHash: "test-price-book", title: "旧草稿", customerName: "旧客户", requestId: "legacy-request",
      builder: {
        discountPct: 100, generatedItemIds: [], estimate: null,
        items: [], requirement: { text: "旧需求", completed: false, materials: [] },
      },
    };
    sessionStorage.setItem(legacyQuoteDraftKey(7)!, JSON.stringify(legacy));
    writeEstimateJobRef(legacyQuoteEstimateJobKey(7), { requestId: "legacy-job", content: "旧需求", priceBookId: 7 });
    const listed = listQuoteDrafts(sessionStorage, 7, now);
    expect(listed).toHaveLength(1);
    expect(listed[0].title).toBe("旧草稿");
    expect(listed[0].builder.requirement.estimateJob).toEqual({ requestId: "legacy-job", content: "旧需求", priceBookId: 7 });
    expect(quoteDraftIndexKey(7)).toBe("fde:quote-drafts:v1:7");
    expect(quoteDraftKey(7, listed[0].draftId)).not.toBeNull();
    expect(sessionStorage.getItem(legacyQuoteDraftKey(7)!)).toBeNull();
    expect(sessionStorage.getItem(legacyQuoteEstimateJobKey(7))).toBeNull();
  });

  it("迁移损坏的旧草稿会被清理，不影响新建报价", () => {
    sessionStorage.setItem(legacyQuoteDraftKey(7)!, "{broken");
    expect(listQuoteDrafts(sessionStorage, 7, now)).toEqual([]);
    expect(sessionStorage.getItem(legacyQuoteDraftKey(7)!)).toBeNull();
  });
});
