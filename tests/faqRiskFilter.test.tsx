// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../src/components/common/AppConfirm";

const fixtures = vi.hoisted(() => ({
  faqs: [] as Record<string, unknown>[],
  customers: [{ id: 1, name: "演示制造企业" }],
}));

vi.mock("../src/providers/trpc", () => {
  const noopMutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  const query = (read: () => unknown) => ({ useQuery: () => ({ data: read(), isLoading: false }) });
  const utils = {
    aggregate: { listAllFaqItems: { invalidate: vi.fn() } },
    customer: { listByName: { invalidate: vi.fn() } },
  };
  return {
    trpc: {
      useUtils: () => utils,
      aggregate: {
        listAllFaqItems: query(() => fixtures.faqs),
        createFaqItem: { useMutation: noopMutation },
        updateFaqItem: { useMutation: noopMutation },
        deleteFaqItem: { useMutation: noopMutation },
      },
      customer: { list: query(() => fixtures.customers) },
    },
  };
});

// 页面写权限按归属判定（#79）依赖 useAuth；此处固定为普通成员账号，避免依赖 React Query 上下文。
vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, username: "faq-risk-tester", role: "member" }, isAdmin: false }),
}));

import FaqCenter from "../src/pages/FaqCenter";
import RiskBadge from "../src/components/common/RiskBadge";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fixtures.faqs = [
    { id: 1, question: "高风险问题", answer: "高风险回答", risk: "high", customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
    { id: 2, question: "中风险问题", answer: "中风险回答", risk: "medium", customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
    { id: 3, question: "低风险问题", answer: "低风险回答", risk: "low", customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
    { id: 4, question: "中文高风险问题", answer: "中文高风险回答", risk: "高风险", customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
    { id: 5, question: "空风险问题", answer: "空风险回答", risk: null, customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
    { id: 6, question: "数字风险问题", answer: "数字风险回答", risk: 123, customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false },
  ];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ConfirmProvider>{node}</ConfirmProvider>
      </MemoryRouter>,
    );
  });
}

function riskFilterSelect(): HTMLSelectElement {
  const select = Array.from(host.querySelectorAll("select")).find(candidate =>
    Array.from(candidate.options).some(option => option.textContent === "全部风险"),
  );
  expect(select).toBeTruthy();
  return select as HTMLSelectElement;
}

async function chooseRiskFilter(value: string) {
  const select = riskFilterSelect();
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("FAQ 风险筛选健壮性（#61）", () => {
  it("混合 high/medium/low/中文/null/数字数据时正常渲染，未知值显示未知风险", async () => {
    await render(<FaqCenter />);
    expect(host.textContent).toContain("高风险问题");
    expect(host.textContent).toContain("中风险问题");
    expect(host.textContent).toContain("低风险问题");
    expect(host.textContent).toContain("中文高风险问题");
    expect(host.textContent).toContain("空风险问题");
    expect(host.textContent).toContain("数字风险问题");
    expect(host.textContent).toContain("未知风险");
  });

  it("高风险计数把英文 high 与中文高风险归一化后统计", async () => {
    await render(<FaqCenter />);
    expect(host.textContent).toContain("2个高风险FAQ需特别注意");
  });

  it("切换风险筛选后只显示对应等级，不崩溃且未知值不参与计数", async () => {
    await render(<FaqCenter />);
    await chooseRiskFilter("high");
    expect(host.textContent).toContain("高风险问题");
    expect(host.textContent).toContain("中文高风险问题");
    expect(host.textContent).not.toContain("中风险问题");
    expect(host.textContent).not.toContain("低风险问题");
    expect(host.textContent).not.toContain("空风险问题");
    expect(host.textContent).not.toContain("数字风险问题");

    await chooseRiskFilter("medium");
    expect(host.textContent).toContain("中风险问题");
    expect(host.textContent).not.toContain("高风险问题");
    expect(host.textContent).not.toContain("中文高风险问题");

    await chooseRiskFilter("low");
    expect(host.textContent).toContain("低风险问题");
    expect(host.textContent).not.toContain("中风险问题");

    await chooseRiskFilter("all");
    expect(host.textContent).toContain("空风险问题");
    expect(host.textContent).toContain("数字风险问题");
  });

  it("RiskBadge 对非字符串与未知值安全归一化，保留原有等级展示", async () => {
    const badgeHost = document.createElement("div");
    document.body.append(badgeHost);
    const badgeRoot = createRoot(badgeHost);
    await act(async () => {
      badgeRoot.render(
        <>
          <RiskBadge level="high" />
          <RiskBadge level="medium" />
          <RiskBadge level="low" />
          <RiskBadge level="高风险" />
          <RiskBadge level={123} />
          <RiskBadge level={null} />
        </>,
      );
    });
    const text = badgeHost.textContent ?? "";
    expect(text).toContain("高风险");
    expect(text).toContain("中风险");
    expect(text).toContain("低风险");
    expect(text).toContain("未知风险");
    expect(text).not.toContain("TypeError");
    await act(async () => badgeRoot.unmount());
    badgeHost.remove();
  });
});
