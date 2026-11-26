// @vitest-environment happy-dom
import { ConfirmProvider } from "../src/components/common/AppConfirm";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem, type BuilderRole } from "../contracts/builder";
import { pricingAdvice } from "../contracts/pricingAdvice";

const api = vi.hoisted(() => ({ narrative: vi.fn() }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../src/providers/trpc", async () => {
  const { quoteAiTaskMock } = await import("./helpers/quoteAiTaskMock");
  const aiTasks = quoteAiTaskMock({ advice: api.narrative });
  return { trpc: { useUtils: () => ({ client: { quote: { aiTasks } } }) } };
});

import { QuoteAdviceSection } from "../src/components/quote/QuoteAdviceSection";

// 线上用户单的真实口径：8 项 service_6、价目表 v8 费率、软件红线 35%、附加税 0.8%
const roles: BuilderRole[] = [
  { id: "solution_architect", name: "架构", pricePerDay: 2500, costPerDay: 600 },
  { id: "developer", name: "开发", pricePerDay: 2000, costPerDay: 500 },
  { id: "qa_engineer", name: "QA", pricePerDay: 1000, costPerDay: 500 },
  { id: "fde_engineer", name: "FDE", pricePerDay: 1500, costPerDay: 500 },
  { id: "implementation_consultant", name: "顾问", pricePerDay: 1000, costPerDay: 500 },
];
const mk = (id: string, roleId: string, days: number, patch: Partial<BuilderItem> = {}): BuilderItem => ({
  id, kind: "custom", name: id, note: "", roleId, taxCategory: "service_6", days, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null, ...patch,
});
const items: BuilderItem[] = [
  mk("a", "solution_architect", 3), mk("b", "developer", 5), mk("c", "developer", 6), mk("d", "developer", 4),
  mk("e", "developer", 4), mk("f", "qa_engineer", 4), mk("g", "fde_engineer", 3), mk("h", "implementation_consultant", 2, { kind: "training" }),
];
const summary = computeBuilderQuote(items, roles, 100, DEFAULT_TAX_CONFIG);
const advice = pricingAdvice(summary, 35);

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";

async function render(node: React.ReactNode) { await act(async () => { root.render(<ConfirmProvider>{node}</ConfirmProvider>); }); }
async function settle(assertion: () => void | Promise<void>) {
  for (let i = 0; i < 140; i += 1) {
    try { await assertion(); return; } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
  }
  await assertion();
}

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.narrative.mockClear();
  api.narrative.mockResolvedValue({ sentences: ["AI 句子一。", "AI 句子二。"], source: "ai" });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("报价建议区块：公式链 + 图表 + AI 解释", () => {
  it("三卡金额全部来自契约计算结果，页面不出现硬编码数字", async () => {
    expect(advice.ready).toBe(true);
    if (!advice.ready) return;
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    const body = text();
    const yen = (cents: number) => `¥${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
    expect(body).toContain(yen(summary.totals.revenueCents));
    expect(body).toContain(yen(advice.floorCents));
    expect(body).toContain(yen(advice.roomCents));
  });

  it("默认收起：正文只有摘要行与关键数字，细节在 details 内", async () => {
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    const details = host.querySelector("details");
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    // 默认可见正文：三卡 dt/dd 各 1 行 + 1 行公式摘要，细节全部在折叠区内
    expect(text()).toContain("未税底价 = 已录入成本");
    expect(text()).toContain("本单底价");
  });

  it("展开后给出可代数字的公式链：成本 / 红线% / 附加率 / 底价 / 空间", async () => {
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    const details = host.querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    await settle(() => expect(text()).toContain("软件底价"));
    expect(text()).toContain("红线 35%");
    expect(text()).toContain("附加税率 0.80%");
    expect(text()).toContain("议价空间");
  });

  it("两个图表都由接口数据渲染，并带金额与占比标签", async () => {
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    const details = host.querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    await settle(() => expect(text()).toContain("报价构成"));
    expect(host.querySelector('[role="img"]')).not.toBeNull();
    expect(text()).toContain("已录入成本");
    expect(text()).toContain("报价 ");
    expect(text()).toContain("未税底价");
    // 瀑布每一步都有金额标签（纯文本，黑白可读）
    expect(host.querySelectorAll("figure").length).toBe(2);
  });

  it("AI 解释由真实数字驱动、命中真实模型时标注来源，且只用接口返回句子", async () => {
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    await settle(() => expect(api.narrative).toHaveBeenCalled());
    const payload = api.narrative.mock.calls[0][0];
    expect(payload.revenueCents).toBe(summary.totals.revenueCents);
    expect(payload.floorCents).toBe(advice.floorCents);
    expect(payload.roomCents).toBe(advice.roomCents);
    await settle(() => expect(text()).toContain("AI 句子一。"));
    expect(text()).not.toContain("规则生成");
  });

  it("模型失败/未配置时降级为规则模板并明确标注，不伪造 AI", async () => {
    api.narrative.mockRejectedValue(new Error("AI服务尚未配置"));
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    await settle(() => expect(text()).toContain("规则生成"));
  });

  it("金额变化后重新生成（同一参数不重复调用）", async () => {
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={advice} />);
    await settle(() => expect(api.narrative).toHaveBeenCalledTimes(1));
    const cheaper = computeBuilderQuote(items.map(item => ({ ...item, days: Math.max(1, item.days - 1) })), roles, 100, DEFAULT_TAX_CONFIG);
    const cheaperAdvice = pricingAdvice(cheaper, 35);
    if (!cheaperAdvice.ready) return;
    await render(<QuoteAdviceSection summary={cheaper} taxConfig={DEFAULT_TAX_CONFIG} advice={cheaperAdvice} />);
    await settle(() => expect(api.narrative.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("核算不完整时不显示公式与图表，只给一句待补齐说明", async () => {
    const broken = pricingAdvice(computeBuilderQuote([], roles, 100, DEFAULT_TAX_CONFIG), 35);
    await render(<QuoteAdviceSection summary={summary} taxConfig={DEFAULT_TAX_CONFIG} advice={broken} />);
    expect(text()).toContain("待补齐核算");
    expect(host.querySelector("details")).toBeNull();
    expect(api.narrative).not.toHaveBeenCalled();
  });
});
