import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteBreakdownView } from "../src/components/quote/QuoteBreakdownView";
import { computeQuote, defaultPriceBookRules } from "../contracts/quote";

const rules = defaultPriceBookRules();
rules.laborRoles = [{ key: "algo", name: "算法专家", dailyRate: 6500, costDailyRate: 3200 }];
rules.projectSettings = { managementPercent: 0, contingencyPercent: 0, marginFloorPercent: 90 };
const breakdown = computeQuote({
  mode: "project", phases: [{ key: "deploy", name: "推理部署", description: "交付推理服务与验收报告", lines: [{ roleKey: "algo", days: 10 }] }],
  expenses: [], taxMode: "exclusive", manualDiscountPercent: 0,
}, rules, 1);

describe("真实报价组件的屏幕与打印呈现", () => {
  it("A/B 共享可打印表格，隐藏人天时保留交付模块与金额", () => {
    const render = mode => renderToStaticMarkup(createElement(QuoteBreakdownView, {
      breakdown, presentationMode: mode, customerView: true, alwaysShowExplanations: true,
    }));
    const valueHtml = render("value_pack");
    const dayHtml = render("man_day");
    expect(valueHtml).toContain("print:block");
    expect(valueHtml).toContain("1 套交付模块");
    expect(valueHtml).toContain("交付推理服务与验收报告");
    expect(valueHtml).toContain("65,000");
    expect(valueHtml).not.toMatch(/人天|算法专家|低于底线|内部成本|毛利率/);
    expect(dayHtml).toContain("10 人天");
    expect(dayHtml).toContain("算法专家");
    expect(dayHtml).toContain("65,000");
  });
});
