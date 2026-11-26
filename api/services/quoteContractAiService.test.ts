import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseContractReview, reviewContractClauses, ruleContractReview } from "./quoteContractAiService";
import type { QuoteContractDocument } from "@contracts/quoteContract";
import { chatJson } from "../lib/llm";
import { annotationAuthorColor } from "@contracts/quoteContractReview";

vi.mock("../lib/llm", () => ({ chatJson: vi.fn() }));

const docFixture = {
  content: {
    clauses: {
      purchaseService: "第一章 采购及服务内容：甲方按采购订单机制向乙方采购服务，交付方式为现场交付。",
      serviceTerm: "1. 服务期限：本合同项下服务期限为 ________ 起至 ________ 止。",
      payment: "第三章 价款及支付：电汇支付，付款节点为签订后 30 日内 30%，验收后 60%，质保金 10%。",
      acceptance: "第四章 服务验收与异议：交付后 5 个工作日内验收，逾期视为通过。",
      intellectualProperty: "第五章 所有权和知识产权：定制成果归甲方所有。",
      confidentialityCompliance: "第六章 保密及合规：双方互负保密义务。",
      liability: "第七章 违约责任：逾期按日 0.5% 计。",
      forceMajeure: "第八章 免责条款：不可抗力情形下双方免责。",
      disputeResolution: "第九章 争议解决：甲方所在地法院管辖。",
      effectiveness: "第十章 合同的生效和变更：双方盖章生效。",
      otherTerms: "第十一章 其他约定：案例宣传需书面同意；责任上限为合同总额。",
    },
  },
  amounts: {
    subtotalText: "¥225,100.00", discountText: "¥0.00", taxText: "¥13,506.00",
    totalText: "¥238,606.00", totalChinese: "人民币贰拾叁万捌仟陆佰零陆元整", currency: "CNY",
  },
} as unknown as QuoteContractDocument;

describe("focused contract suggestion", () => {
  const actor = { id: 1, role: "admin", displayName: "验收人" };
  const focus = { clauseKey: "payment", clauseText: `${"别段".repeat(260)}电汇支付，电汇支付。`, quote: "电汇支付", occurrence: 1, advice: "请明确方式", severity: "must-fix" } as const;
  const factFocus = { clauseKey: "serviceTerm", clauseText: "1. 服务期限：本合同项下服务期限为 ________ 起至 ________ 止。", quote: "________", occurrence: 0, advice: "服务期限未填写", severity: "must-fix" } as const;
  const run = (input = { ...focus } as unknown, editable = true) => reviewContractClauses(actor,
    { contractId: 1, focus: input as typeof focus }, { document: { ...docFixture, editable }, operationTimeoutMs: 60_000 });
  beforeEach(() => vi.mocked(chatJson).mockReset());

  it("sends one short request and keeps the original occurrence and severity", async () => {
    vi.mocked(chatJson).mockResolvedValue({ suggestion: "以银行电汇方式支付" });
    const result = await run();
    expect(result).toMatchObject({ source: "ai-model", sections: { annotations: [{ clauseKey: "payment", quote: focus.quote, occurrence: 1,
      severity: "must-fix", suggestion: "以银行电汇方式支付" }] } });
    expect(chatJson).toHaveBeenCalledTimes(1);
    const [messages, , opts] = vi.mocked(chatJson).mock.calls[0];
    expect((messages[1].content as string).length).toBeLessThan(420);
    expect(messages[1].content).not.toContain(docFixture.amounts.totalText);
    expect(opts).toMatchObject({ operationTimeoutMs: 12_000, maxAttempts: 1 });
  });

  it("stamps the review trigger person on the result and each annotation", async () => {
    vi.mocked(chatJson).mockResolvedValue({ suggestion: "以银行电汇方式支付" });
    const result = await run();
    expect(result.author).toMatchObject({ userId: 1, name: "验收人", colorKey: annotationAuthorColor(1) });
    expect(result.sections.annotations[0].authors[0]).toMatchObject({ userId: 1, name: "验收人", colorKey: annotationAuthorColor(1) });
  });

  it("uses the local model to draft a blank placeholder without inventing a calendar date", async () => {
    vi.mocked(chatJson).mockResolvedValue({ suggestion: "1. 服务期限：本合同项下服务期限自双方签署之日起算，具体起止日期以采购订单载明为准。" });
    const result = await run(factFocus);
    expect(result).toMatchObject({ source: "ai-model", sections: { annotations: [{ clauseKey: "serviceTerm",
      quote: "________", occurrence: 0, suggestion: "1. 服务期限：本合同项下服务期限自双方签署之日起算，具体起止日期以采购订单载明为准。" }] } });
    expect(chatJson).toHaveBeenCalledTimes(1);
    const [messages, , opts] = vi.mocked(chatJson).mock.calls[0];
    expect(messages[1].content).toContain("本合同项下服务期限为 ________ 起至 ________ 止");
    expect(opts).toMatchObject({ maxAttempts: 1, maxTokens: 700 });
  });

  it("rejects AI-drafted calendar dates for a blank placeholder", async () => {
    vi.mocked(chatJson).mockResolvedValue({ suggestion: "服务期限为 2026年11月20日 起至 2027年11月19日 止。" });
    expect(await run(factFocus)).toMatchObject({ source: "rule" });
  });

  it("does not one-shot rewrite an over-long blank clause", async () => {
    expect(await run({ ...factFocus, clauseText: `${"长".repeat(1300)} ________ 止。` })).toMatchObject({ source: "rule" });
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("does not call the model for stale anchors or read-only contracts", async () => {
    expect(await run({ ...focus, occurrence: 2 })).toMatchObject({ source: "rule" });
    await expect(run(focus, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("keeps the original annotation when the response introduces a new number or fails", async () => {
    vi.mocked(chatJson).mockResolvedValueOnce({ suggestion: "在 5 个工作日内电汇支付" }).mockRejectedValueOnce(new Error("upstream unavailable"));
    for (let i = 0; i < 2; i++) {
      expect(await run()).toMatchObject({ source: "rule", sections: { annotations: [{ quote: focus.quote, occurrence: 1, suggestion: "" }] } });
    }
    expect(chatJson).toHaveBeenCalledTimes(2);
  });
});

describe("parseContractReview", () => {
  it("按四节解析 agent 纯文本输出", () => {
    const raw = [
      "结论：有 2 处必须改，3 类缺失条款，改完可签。",
      "必改项：",
      "- 违约责任：未写封顶与免责情形→累计罚金可能超过合同总额",
      "- 知识产权：未保留我方既有权利→可能被扩大解释为基座转让",
      "缺失项：",
      "- 质保条款：未写质保范围与 SLA",
      "- 验收：未写验收标准",
      "下一步：",
      "- 补齐占位符后交法务复核",
    ].join("\n");
    const parsed = parseContractReview(raw);
    expect(parsed.conclusion).toContain("2 处必须改");
    expect(parsed.mustFix).toHaveLength(2);
    expect(parsed.missing).toHaveLength(2);
    expect(parsed.nextSteps).toHaveLength(1);
    expect(parsed.mustFix[0]).toContain("违约责任");
  });

  it("markdown 表格/加粗能清洗掉", () => {
    const parsed = parseContractReview("**结论**：三处风险。\n## 必改项\n- **违约**：未写封顶");
    expect(parsed.conclusion).toContain("三处风险");
    expect(parsed.mustFix[0]).toContain("未写封顶");
  });

  it("空输出兜底为人工复核提示", () => {
    const parsed = parseContractReview("");
    expect(parsed.conclusion).toContain("人工复核");
  });
});

describe("ruleContractReview（降级路径）", () => {
  it("发现占位符 → mustFix；条款过短 → missing", () => {
    const result = ruleContractReview(docFixture);
    expect(result.mustFix.join(" ")).toContain("服务期限");
    expect(result.mustFix.join(" ")).toContain("占位符");
    expect(result.conclusion).toContain("法务复核");
  });

  it("规则兜底同时产出可定位的占位符批注", () => {
    const result = ruleContractReview(docFixture);
    const annotation = result.annotations.find(item => item.clauseKey === "serviceTerm" && item.quote === "________");
    expect(annotation).toMatchObject({ severity: "must-fix", occurrence: 0 });
  });
});

describe("parseContractReview 正文批注", () => {
  const rawWith = (annotation: object) => [
    "结论：有 1 处必须改。",
    "必改项：价款及支付：首付款比例偏高。",
    `批注JSON：${JSON.stringify([annotation])}`,
  ].join("\n");

  it("解析 agent JSON 批注并校验原文锚点", () => {
    const parsed = parseContractReview(rawWith({
      clause: "payment", level: "must-fix",
      quote: "付款节点为签订后 30 日内 30%",
      advice: "首付款比例偏高，建议降低首付、提高验收后比例。",
      suggestion: "付款节点为签订后 30 日内 20%，验收后 70%，质保金 10%",
    }), docFixture);
    const annotation = parsed.annotations.find(item => item.clauseKey === "payment" && item.advice.includes("首付款"));
    expect(annotation).toMatchObject({ severity: "must-fix" });
    expect(annotation?.quote).toBe("付款节点为签订后 30 日内 30%");
    expect(annotation?.occurrence).toBe(0);
    expect(annotation?.suggestion).toContain("20%");
  });

  it("模型编造原文时退化为条款级批注，不产生虚假高亮也不自动改写", () => {
    const parsed = parseContractReview(rawWith({
      clause: "payment", level: "must-fix",
      quote: "这句原文在合同里不存在",
      advice: "付款条件表述不清。",
      suggestion: "建议整段重写为：付款条件以双方书面确认为准。",
    }), docFixture);
    const annotation = parsed.annotations.find(item => item.advice.includes("付款条件"));
    expect(annotation?.clauseKey).toBe("payment");
    expect(annotation?.quote).toBe("");
    expect(annotation?.suggestion).toBe("");
  });

  it("中文条款名能映射到 clauseKey", () => {
    const parsed = parseContractReview([
      "结论：有 1 处必须改。",
      `批注JSON：${JSON.stringify([{ clause: "违约责任", level: "must-fix", quote: "逾期按日 0.5% 计", advice: "违约金比例偏高。", suggestion: "逾期按日 0.1% 计，累计不超过合同总额 20%。" }])}`,
    ].join("\n"), docFixture);
    const annotation = parsed.annotations.find(item => item.advice.includes("违约金"));
    expect(annotation?.clauseKey).toBe("liability");
    expect(annotation?.quote).toContain("0.5%");
  });

  it("模型没给 JSON 时按四节「条款名：说明」生成条款级批注", () => {
    const parsed = parseContractReview("结论：有风险。\n必改项：违约责任：未写封顶与免责情形。\n缺失项：质保条款：未写质保范围。");
    const annotation = parsed.annotations.find(item => item.clauseKey === "liability");
    expect(annotation).toMatchObject({ severity: "must-fix", quote: "" });
    expect(annotation?.advice).toContain("未写封顶");
  });

  it("agent 只给结论和批注时自动汇总报告四节", () => {
    const parsed = parseContractReview([
      "结论：违约金畸高、验收期过短，须先修正再送签。",
      `批注JSON：${JSON.stringify([
        { clause: "liability", level: "must-fix", quote: "逾期按日 0.5% 计", advice: "违约金偏高且无上限。", suggestion: "按日 0.1% 计，累计不超过 10%。" },
        { clause: "acceptance", level: "suggest", quote: "", advice: "建议明确验收标准与异议期限。" },
      ])}`,
    ].join("\n"), docFixture);
    expect(parsed.conclusion).toContain("须先修正");
    expect(parsed.mustFix.join(" ")).toContain("违约金偏高");
    expect(parsed.missing.join(" ")).toContain("验收标准");
    expect(parsed.nextSteps.length).toBeGreaterThan(0);
  });

  it("AI 批注已覆盖占位符时不再追加重复的规则批注", () => {
    const parsed = parseContractReview([
      "结论：服务期限留空，须补齐。",
      `批注JSON：${JSON.stringify([{
        clause: "serviceTerm", level: "must-fix",
        quote: "本合同项下服务期限为 ________ 起至 ________ 止",
        advice: "服务期限两端留空，交付期、验收与违约金起算均无依据。",
        suggestion: "服务期限为自双方签署之日起 12 个月，具体起止日期以采购订单载明为准。",
      }])}`,
    ].join("\n"), docFixture);
    const serviceTermAnnotations = parsed.annotations.filter(item => item.clauseKey === "serviceTerm");
    expect(serviceTermAnnotations).toHaveLength(1);
    expect(serviceTermAnnotations[0].quote).toContain("________");
  });
});
