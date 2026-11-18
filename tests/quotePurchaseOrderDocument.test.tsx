// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builderItemsToProjectConfig, DEFAULT_TAX_CONFIG, type BuilderItem } from "../contracts/builder";
import { computeQuote, defaultPriceBookRules } from "../contracts/quote";
import { purchaseOrderLines, purchaseOrderTotals } from "../contracts/quoteExport";
import { QuotePurchaseOrderDocument } from "../src/components/quote/QuotePurchaseOrderDocument";

/**
 * 采购订单版式（服务销售合同附件一）：
 * 锁住两段表结构（年度订阅/运维/增值 + 定制化人天）、逐行税率与金额派生，以及不出现内部术语。
 */

const rules = defaultPriceBookRules();
rules.laborRoles = [{ key: "solution_architect", name: "解决方案架构师", dailyRate: 2400, costDailyRate: 900 }];

const base = {
  note: "",
  roleId: "solution_architect",
  taxCategory: "service_6" as const,
  days: 0,
  factor: 1,
  headcount: 0,
  months: 0,
  extraCost: 0,
  discountPct: null,
};

const items: BuilderItem[] = [
  { ...base, id: "hw", kind: "hardware", name: "8 卡 GPU 推理服务器", note: "整机与三年维保", quantity: 2, unit: "per_unit", unitPrice: 120_000, unitCost: 100_000, taxCategory: "hardware_13" },
  { ...base, id: "ops", kind: "supply", name: "平台运维服务", note: "7×24 远程运维与巡检", quantity: 1, unit: "per_year", unitPrice: 60_000, unitCost: 24_000, catalogCategory: "cloud" },
  { ...base, id: "svc", kind: "custom", name: "Agent 部署与邮件处理", note: "部署、调优与邮件处理配置", days: 40, taxCategory: "service_6" },
];

const breakdown = computeQuote(builderItemsToProjectConfig(items, 100, DEFAULT_TAX_CONFIG), rules, 1);
const quote = {
  quoteNo: "SZKT-20261117-0001",
  title: "Agent 部署+运维+邮件处理",
  customerName: "示例客户",
  ownerName: "本地开发",
  createdAt: "2026-11-17T00:00:00.000Z",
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

describe("采购订单版式", () => {
  it("按行类型自动分组：硬件/运维进年度段，定制服务进人天段，税率逐行回查", () => {
    const rows = purchaseOrderLines(breakdown);
    expect(rows.filter(row => row.group === "annual").map(row => row.productType)).toEqual(["硬件产品", "产品运维"]);
    expect(rows.filter(row => row.group === "custom").map(row => row.productType)).toEqual(["定制化服务"]);
    expect(rows.find(row => row.key.startsWith("mixed-hw"))?.rateLabel).toBe("13%");
    expect(rows.find(row => row.key.startsWith("mixed-ops"))?.rateLabel).toBe("6%");
    // 行金额合计 = 报价折后未税收入；含税合计 = 未税 + 逐行税额。
    const annual = purchaseOrderTotals(rows.filter(row => row.group === "annual"));
    const custom = purchaseOrderTotals(rows.filter(row => row.group === "custom"));
    expect(annual.excludingTaxCents + custom.excludingTaxCents).toBe(breakdown.totals.subtotalCents - breakdown.totals.discountCents);
    expect(annual.includingTaxCents + custom.includingTaxCents).toBe(breakdown.totals.totalCents);
  });

  it("渲染两段表头与合计，表内不出现内部成本/毛利字样", async () => {
    await render(<QuotePurchaseOrderDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    const tables = Array.from(host.querySelectorAll("article.quote-doc table"));
    expect(tables).toHaveLength(2);
    expect(tables[0].textContent).toContain("产品类型");
    expect(tables[0].textContent).toContain("单价（未税）");
    expect(tables[0].textContent).toContain("8 卡 GPU 推理服务器");
    expect(tables[0].textContent).toContain("平台运维服务");
    expect(tables[1].textContent).toContain("数量（人天）");
    expect(tables[1].textContent).toContain("Agent 部署与邮件处理");

    const text = host.textContent ?? "";
    expect(text).toContain("每年总价（含税）");
    expect(text).toContain("总价（含税）");
    expect(text).toContain("交付地点及信息");
    expect(text).not.toContain("毛利");
    expect(text).not.toContain("内部成本");
    expect(text).not.toContain("成本率");
  });

  it("金额展示两位小数并带人民币符号", async () => {
    await render(<QuotePurchaseOrderDocument quote={quote} revision={{ revisionNo: 1, priceBookVersion: 1, breakdownJson: breakdown }} />);
    const amounts = Array.from(host.querySelectorAll("article.quote-doc td")).map(cell => cell.textContent ?? "");
    const money = amounts.filter(value => value.startsWith("¥"));
    expect(money.length).toBeGreaterThan(0);
    for (const value of money) expect(value).toMatch(/^¥[\d,]+\.\d{2}$/);
  });
});
