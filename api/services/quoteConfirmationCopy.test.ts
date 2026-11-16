import { describe, expect, it } from "vitest";
import { buildCopyText, buildEmailText, buildImText, defaultMailSubject } from "./quoteConfirmationCopy";
import type { QuoteConfirmationDocument } from "@contracts/quoteConfirmation";

function doc(): QuoteConfirmationDocument {
  return {
    quoteId: 1,
    quoteNo: "QT20261116001",
    title: "某客户大模型平台项目",
    customerName: "某客户",
    status: "draft",
    statusLabel: "草稿",
    ownerName: "李四",
    issuedOn: "2026 年 11 月 16 日",
    generatedAt: "2026-11-16T00:00:00.000Z",
    replyDeadline: "2026 年 11 月 23 日",
    replyDeadlineDays: 7,
    customer: { name: "某客户", contactName: null, contactPhone: null, contactEmail: null },
    vendor: {
      name: "神州数码集团 · 神州鲲泰 · FDE 技术交付中心",
      contactName: "张三",
      contactPhone: "13800000000",
      contactEmail: "zhang@example.com",
    },
    summary: {
      mode: "project", modeLabel: "项目型交付报价", priceModeLabel: "含税", revisionNo: 3, priceBookVersion: 1,
      subtotalText: "¥1,000.00", discountText: "无", taxText: "¥60.00", totalText: "¥1,060.00",
      totalChinese: "壹仟零陆拾元整", currency: "CNY", validUntil: "2026-12-31",
      workloadText: "有效工作量 42 人天", deliveryText: "按报价明细交付", lineCount: 2,
      highlights: ["大模型推理平台", "管理员培训"],
    },
    items: [
      { id: "ci-scope", ruleKey: "scope", topic: "交付范围", question: "报价明细是否覆盖全部需求？", assumption: "仅含已列明交付内容。", replyMode: "yes_no_note", source: "auto" },
      { id: "ci-timeline", ruleKey: "timeline", topic: "交付周期与里程碑", question: "请确认期望上线时间。", assumption: "", replyMode: "fill_blank", placeholder: "例：4 月 30 日", source: "auto" },
    ],
    itemsEdited: false,
    savedAt: null,
  };
}

const INTERNAL_WORDS = ["成本", "毛利", "红线", "内部", "利润", "底价", "审批阈值"];

function assertNoInternal(text: string) {
  for (const word of INTERNAL_WORDS) expect(text.includes(word), `出现内部词：${word}`).toBe(false);
}

describe("confirmation copy text", () => {
  it("IM text contains greeting, quote meta, summary, numbered items, deadline and signature", () => {
    const text = buildImText(doc());
    expect(text).toContain("某客户 您好");
    expect(text).toContain("QT20261116001");
    expect(text).toContain("v3");
    expect(text).toContain("¥1,060.00");
    expect(text).toContain("1. 【交付范围】");
    expect(text).toContain("2. 【交付周期与里程碑】");
    expect(text).toContain("2026 年 11 月 23 日");
    expect(text).toContain("神州数码集团 · 神州鲲泰 · FDE 技术交付中心");
    assertNoInternal(text);
    expect(text.split("\n").every(line => line.length < 400)).toBe(true);
  });

  it("email text contains full summary table, per-item assumptions and reply placeholders", () => {
    const text = buildEmailText(doc());
    expect(text).toContain("一、报价摘要");
    expect(text).toContain("壹仟零陆拾元整");
    expect(text).toContain("未税小计：¥1,000.00");
    expect(text).toContain("我方默认假设：仅含已列明交付内容。");
    expect(text).toContain("贵方回复：客户填写（例：4 月 30 日）");
    expect(text).toContain("四、联系方式");
    expect(text).toContain("报价负责人：李四");
    assertNoInternal(text);
  });

  it("routes kinds through buildCopyText and produces distinct formats", () => {
    const document = doc();
    const im = buildCopyText(document, "im");
    const email = buildCopyText(document, "email");
    expect(im).not.toBe(email);
    expect(email.length).toBeGreaterThan(im.length);
    expect(im.startsWith("【客户需求与报价确认单】")).toBe(true);
  });

  it("derives a subject with customer, sheet number and version", () => {
    expect(defaultMailSubject(doc())).toBe("某客户｜客户需求与报价确认单（QT20261116001 v3）");
  });
});
