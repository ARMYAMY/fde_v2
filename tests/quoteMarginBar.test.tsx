// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem, type BuilderRole } from "../contracts/builder";
import { QuoteMarginBar, type DiscountOffer } from "../src/components/quote/QuoteMarginBar";

const ROLES: BuilderRole[] = [{ id: "architect", name: "架构师", pricePerDay: 2000, costPerDay: 1000 }];
const ITEMS: BuilderItem[] = [{
  id: "design", kind: "custom", name: "方案设计", note: "", roleId: "architect",
  taxCategory: "service_6", days: 10, factor: 1, headcount: 0, months: 0, extraCost: 0,
  discountPct: null, priceOverride: null,
}];

function offer(offPct: number): DiscountOffer {
  const quote = computeBuilderQuote(ITEMS, ROLES, 100 - offPct, DEFAULT_TAX_CONFIG);
  return {
    offPct, payablePct: 100 - offPct,
    totalCents: quote.totals.totalCents, profitCents: quote.totals.grossProfitCents,
    marginPct: quote.marginPct, belowFloor: quote.belowFloor, missingCost: quote.missingCostRates,
  };
}

const OFFERS = [0, 2, 5, 10, 15].map(offer);

let host: HTMLDivElement;
let root: Root;

async function render(node: ReactNode) { await act(async () => { root.render(node); }); }
function getLabel(label: string): HTMLInputElement {
  const found = host.querySelector(`[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing element: ${label}`);
  return found as HTMLInputElement;
}
function button(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).filter(candidate => (candidate.textContent?.trim() ?? "").startsWith(text));
  if (found.length !== 1) throw new Error(`Missing or ambiguous button: ${text} (matched ${found.length})`);
  return found[0];
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function fill(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pressEnter(element: HTMLInputElement) {
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

function bar(props: Partial<Parameters<typeof QuoteMarginBar>[0]> = {}) {
  return (
    <QuoteMarginBar
      discountPct={100}
      disabled={false}
      busy={false}
      canOptimize
      plans={null}
      note=""
      offers={OFFERS}
      onDiscountChange={vi.fn()}
      onApplyBudget={() => ""}
      onOptimize={vi.fn()}
      onApplyPlan={vi.fn()}
      {...props}
    />
  );
}

describe("报价控制条：预算定价与折扣比价", () => {
  it("用「整单优惠 + 折扣」表达当前力度，不再出现反向的整单折扣输入", async () => {
    await render(bar({ discountPct: 95 }));
    expect(host.textContent).toContain("整单优惠");
    expect(host.textContent).toContain("5%");
    expect(host.textContent).toContain("9.5 折");
    expect(host.textContent).not.toContain("整单折扣");
  });

  it("预算输入可清空、支持「80万」，回车提交并把输入还原", async () => {
    const onApplyBudget = vi.fn(() => "");
    await render(bar({ onApplyBudget }));
    const input = getLabel("客户含税预算");
    await fill(input, "80万");
    await fill(input, "");
    expect(input.value).toBe("");
    await fill(input, "80万");
    await pressEnter(input);
    expect(onApplyBudget).toHaveBeenCalledWith(800_000);
    expect(input.value).toBe("");
  });

  it("定不到预算时保留输入并显示可定范围", async () => {
    const onApplyBudget = vi.fn(() => "这个预算定不到：当前明细可定 ¥1–¥2（含税）。");
    await render(bar({ onApplyBudget }));
    const input = getLabel("客户含税预算");
    await fill(input, "1万");
    await pressEnter(input);
    expect(onApplyBudget).toHaveBeenCalledWith(10_000);
    expect(input.value).toBe("1万");
    expect(host.textContent).toContain("这个预算定不到");
  });

  it("折扣比价展开后可直接采用 9.5 折", async () => {
    const onDiscountChange = vi.fn();
    await render(bar({ onDiscountChange }));
    await click(button("折扣比价"));
    const panel = host.querySelector("#quote-discount-compare");
    expect(panel).not.toBeNull();
    const row = Array.from(panel!.querySelectorAll("div.rounded-xl")).find(node => node.textContent?.includes("9.5 折"));
    expect(row).toBeTruthy();
    const apply = Array.from(row!.querySelectorAll("button")).find(candidate => candidate.textContent?.trim() === "采用");
    expect(apply).toBeTruthy();
    await click(apply!);
    expect(onDiscountChange).toHaveBeenCalledWith(95);
  });

  it("自定义优惠按减免口径提交：5% → 应付 95%", async () => {
    const onDiscountChange = vi.fn();
    await render(bar({ onDiscountChange }));
    await click(button("折扣比价"));
    const input = getLabel("自定义整单优惠比例");
    await fill(input, "5");
    await pressEnter(input);
    expect(onDiscountChange).toHaveBeenCalledWith(95);
  });

  it("自定义优惠失焦也提交，不必额外点按钮", async () => {
    const onDiscountChange = vi.fn();
    await render(bar({ onDiscountChange }));
    await click(button("折扣比价"));
    const input = getLabel("自定义整单优惠比例");
    await fill(input, "12.5");
    await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(onDiscountChange).toHaveBeenCalledWith(87.5);
  });

  it("没有试算数据时不展示折扣比价入口", async () => {
    await render(bar({ offers: [] }));
    expect(host.textContent).not.toContain("折扣比价");
  });
});
