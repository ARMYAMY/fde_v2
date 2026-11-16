import { describe, expect, it } from "vitest";
import { buildClientCsv, buildInternalCsv, buildQuoteSummary, clientQuoteLines } from "./quoteExport";
import { computeQuote, defaultPriceBookRules, type ProjectQuoteConfig } from "./quote";

const rules = defaultPriceBookRules();
rules.laborRoles = [
  { key: "algo", name: "算法专家", dailyRate: 6500, costDailyRate: 3200 },
  { key: "fde", name: "交付工程师", dailyRate: 3600, costDailyRate: 1900 },
];
rules.projectSettings = { managementPercent: 0, contingencyPercent: 0, marginFloorPercent: 90, hardwareMarginFloorPercent: 8, hardwareTaxPercent: 13, softwareLicenseTaxPercent: 13, softwareEffectiveTaxPercent: 3, surchargeAndStampPercent: 0.8, stampDutyPercent: 0.03, daysPerMonth: 20 };
const config: ProjectQuoteConfig = {
  mode: "project",
  phases: [
    { key: "deploy", name: "推理部署", description: "交付推理服务与验收报告", lines: [
      { roleKey: "algo", days: 10 }, { roleKey: "fde", days: 2 },
    ] },
    { key: "acceptance", name: "联调验收", description: "完成接口联调", lines: [{ roleKey: "fde", days: 3 }] },
  ],
  expenses: [], taxMode: "exclusive", manualDiscountPercent: 0,
};
const breakdown = computeQuote(config, rules, 1);

function rowTotal(mode: "value_pack" | "man_day") {
  return clientQuoteLines(breakdown, mode).filter(line => !line.informational)
    .reduce((sum, line) => sum + line.amountCents, 0);
}

describe("客户预览、打印、CSV 与摘要的一致性", () => {
  it("模式 A 保留交付范围与全部金额，把同一模块的角色行合并，隐藏人天", () => {
    const lines = clientQuoteLines(breakdown, "value_pack");
    const module = lines.find(line => line.label === "推理部署")!;
    expect(module.amountCents).toBe((6500 * 10 + 3600 * 2) * 100);
    expect(module.explanation).toBe("交付推理服务与验收报告");
    expect(lines.filter(line => line.category === "labor")).toHaveLength(2);
    const csv = buildClientCsv(breakdown, "value_pack");
    expect(csv).toContain("推理部署");
    expect(csv).toContain("72200.00");
    expect(csv).not.toMatch(/人天|算法专家|内部成本|毛利/);
    expect(rowTotal("value_pack")).toBe(breakdown.totals.totalCents);
  });

  it("模式 B 呈现人天与角色，金额和模式 A 完全相同", () => {
    const lines = clientQuoteLines(breakdown, "man_day");
    expect(lines.filter(line => line.category === "labor")).toHaveLength(3);
    expect(lines[0].workload).toBe("10 人天");
    expect(buildClientCsv(breakdown, "man_day")).toContain("算法专家");
    expect(rowTotal("man_day")).toBe(rowTotal("value_pack"));
  });

  it("客户导出不会泄露内部成本，内部导出包含成本和红线", () => {
    expect(buildClientCsv(breakdown, "man_day")).not.toMatch(/内部成本|毛利|审批/);
    const csv = buildInternalCsv(breakdown);
    expect(csv).toContain("内部成本");
    expect(csv).toContain("预计毛利");
    expect(csv).toContain("低于红线");
  });

  it("摘要与预览同样保留模块收入，A 隐藏人天、B 显示人天", () => {
    const value = buildQuoteSummary("测试报价", "测试客户", "Q-1", breakdown, "value_pack");
    const day = buildQuoteSummary("测试报价", "测试客户", "Q-1", breakdown, "man_day");
    expect(value).toContain("推理部署");
    expect(value).toContain("72200.00");
    expect(value).not.toContain("人天");
    expect(day).toContain("10 人天");
    const total = (breakdown.totals.totalCents / 100).toFixed(2);
    expect(value).toContain(total);
    expect(day).toContain(total);
  });

  it("CSV 正确转义引号、逗号、换行和可能被 Excel 执行的文本", () => {
    const data = { ...breakdown, lines: [{ ...breakdown.lines[0], label: '=HYPERLINK("example")', explanation: '包含,逗号\n与"引号"' }] };
    const csv = buildClientCsv(data, "man_day");
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain('"包含,逗号\n与""引号"""');
  });
});
