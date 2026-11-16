// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builderItemsToProjectConfig, DEFAULT_TAX_CONFIG, type BuilderItem } from "../contracts/builder";
import { computeQuote, defaultPriceBookRules } from "../contracts/quote";
import { QuoteSheetDocument } from "../src/components/quote/QuoteSheetDocument";

/**
 * 报价单详情页 / A4 预览共用同一份 QuoteSheetDocument：
 * 这里直接渲染它，锁住 6 条修复里属于客户单据本体的部分——
 * 增值税不进明细、第二行只放交付物说明、金额统一两位小数、签章区对称 + 乙方印章水印。
 */

const rules = defaultPriceBookRules();
rules.laborRoles = [{ key: "solution_architect", name: "解决方案架构师", dailyRate: 2400, costDailyRate: 900 }];

const item = (id: string, name: string, note: string, days: number): BuilderItem => ({
  id, kind: "custom", name, note, roleId: "solution_architect", taxCategory: "service_6",
  days, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null,
});

const items: BuilderItem[] = [
  item("a", "需求梳理与 POC 方案设计", "明确验证目标、数据与算力边界", 30),
  item("b", "上线护航与运维交接", "", 10),
];
const breakdown = computeQuote(builderItemsToProjectConfig(items, 100, DEFAULT_TAX_CONFIG), rules, 1);
const quote = {
  quoteNo: "SZKT-20260901-0001",
  title: "大模型推理平台交付",
  customerName: "示例客户",
  ownerName: "本地开发",
  createdAt: "2026-09-01T00:00:00.000Z",
};

let host: HTMLDivElement;
let root: Root;

async function render(node: React.ReactNode) {
  await act(async () => { root.render(node); });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("报价单正文（详情页与 A4 预览共用）", () => {
  it("增值税不出现在明细表：税额只进汇总卡", async () => {
    await render(<QuoteSheetDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    // 快照本身带着 tax 行（服务 6% 增值税），展示层必须把它挡在表格外
    expect(breakdown.lines.some(line => line.category === "tax")).toBe(true);

    const table = host.querySelector("article.quote-doc table")!;
    const rows = [...table.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(items.length);
    expect(table.textContent).not.toContain("增值税");
    expect(table.textContent).not.toContain("人力");

    const summary = host.querySelector(".quote-doc-total")!.closest("section")!;
    expect(summary.textContent).toContain("未税小计");
    expect(summary.textContent).toContain("增值税（6%）");
    expect(summary.textContent).toContain("价税合计");
  });

  it("第二行小字是交付物说明，未填写时整行隐藏", async () => {
    await render(<QuoteSheetDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    const rows = [...host.querySelectorAll("article.quote-doc table tbody tr")];
    const secondLine = (row: Element) => row.querySelectorAll("td:nth-child(2) p")[1] ?? null;

    expect(secondLine(rows[0])?.textContent).toBe("明确验证目标、数据与算力边界");
    expect(secondLine(rows[1])).toBeNull();
    expect(host.querySelector("article.quote-doc")!.textContent).not.toContain("人力");
  });

  it("所有金额都是 ¥ + 千分位 + 两位小数，不出现一位小数", async () => {
    await render(<QuoteSheetDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    const text = host.querySelector("article.quote-doc")!.textContent ?? "";
    expect(text.match(/¥\s?-?[\d,]+\.\d(?!\d)/)).toBeNull();
    expect(text).toContain(`¥${(breakdown.totals.totalCents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    expect(text).toContain(`¥${(breakdown.totals.taxCents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    // 折扣行（负数）把负号提到货币符号前
    expect(text).toContain("¥0.00");
  });

  it("甲乙方签章区同为 3 行，只有乙方带印章水印", async () => {
    await render(<QuoteSheetDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    const section = [...host.querySelectorAll("article.quote-doc section")].find(node => node.textContent?.includes("客户方确认（甲方）"))!;
    const columns = [...section.querySelectorAll(":scope > div")];
    expect(columns).toHaveLength(2);

    for (const column of columns) {
      const labels = [...column.querySelectorAll(".mt-4 > div > span:first-child")].map(span => span.textContent);
      expect(labels).toEqual(["授权代表", "联系电话/邮箱", "签署日期"]);
    }

    expect(columns[0].querySelector("svg.quote-seal")).toBeNull();
    const seal = columns[1].querySelector("svg.quote-seal")!;
    expect(seal).not.toBeNull();
    expect(seal.getAttribute("class")).toContain("opacity-80");
    expect(seal.textContent).toContain("神州鲲泰");
    expect(seal.textContent).toContain("报价专用章");
  });
});
