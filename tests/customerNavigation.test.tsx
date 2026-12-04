// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../src/components/common/AppConfirm";

const fixtures = vi.hoisted(() => ({
  faqs: [] as Record<string, unknown>[],
  tracks: [] as Record<string, unknown>[],
  scenarios: [] as Record<string, unknown>[],
  customers: [{ id: 1, name: "演示制造企业", userId: 1 }],
}));

vi.mock("../src/providers/trpc", () => {
  const noopMutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  const query = (read: () => unknown) => ({ useQuery: () => ({ data: read(), isLoading: false }) });
  const utils = {
    aggregate: {
      listAllFaqItems: { invalidate: vi.fn() },
      listAllTalkTracks: { invalidate: vi.fn() },
      listAllScenarios: { invalidate: vi.fn() },
    },
    customer: { listByName: { invalidate: vi.fn() } },
  };
  return {
    trpc: {
      useUtils: () => utils,
      aggregate: {
        listAllFaqItems: query(() => fixtures.faqs),
        listAllTalkTracks: query(() => fixtures.tracks),
        listAllScenarios: query(() => fixtures.scenarios),
        createFaqItem: { useMutation: noopMutation },
        updateFaqItem: { useMutation: noopMutation },
        deleteFaqItem: { useMutation: noopMutation },
        createTalkTrack: { useMutation: noopMutation },
        updateTalkTrack: { useMutation: noopMutation },
        deleteTalkTrack: { useMutation: noopMutation },
        createScenario: { useMutation: noopMutation },
        updateScenario: { useMutation: noopMutation },
        deleteScenario: { useMutation: noopMutation },
      },
      customer: {
        list: query(() => fixtures.customers),
        listByName: query(() => []),
        getBySlug: query(() => null),
      },
    },
  };
});

// 页面写权限按归属判定（#79）依赖 useAuth；此处固定为普通成员账号，避免依赖 React Query 上下文。
vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, username: "nav-tester", role: "member" }, isAdmin: false }),
}));

import FaqCenter from "../src/pages/FaqCenter";
import TalkTracks from "../src/pages/TalkTracks";
import Scenarios from "../src/pages/Scenarios";
import { builtinCustomerData } from "../src/data/builtinCustomerData";
import { normalizeRiskLevel } from "../src/lib/riskLevel";

const ENCODED_NAME_PATH = "/customers/" + encodeURIComponent(fixtures.customers[0].name);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fixtures.faqs = [];
  fixtures.tracks = [];
  fixtures.scenarios = [];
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

function customerHrefs(): string[] {
  return Array.from(host.querySelectorAll("a")).map(anchor => anchor.getAttribute("href") || "");
}

describe("客户名称跳转（#67）", () => {
  it("合成客户的场景可按明确和潜在需求筛选", async () => {
    fixtures.scenarios = Object.values(builtinCustomerData).flatMap(customer =>
      customer.ai_opportunities.map(item => ({ ...item, customerName: customer.customer_profile.name }))
    ).map((item, index) => ({ ...item, id: index + 1, scenario: `演示筛选场景${index + 1}` }));
    await render(<Scenarios />);
    const visibleCount = () => Array.from(host.querySelectorAll("h3")).filter(item => item.textContent?.startsWith("演示筛选场景")).length;
    expect(visibleCount()).toBe(fixtures.scenarios.length);
    const select = Array.from(host.querySelectorAll("select")).find(item => item.querySelector('option[value="explicit"]'))!;
    expect(select).toBeTruthy();
    for (const type of ["explicit", "potential"]) {
      await act(async () => {
        select.value = type;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const expected = fixtures.scenarios.filter(item => (item.type || "explicit") === type).length;
      expect(expected).toBeGreaterThan(0);
      expect(visibleCount()).toBe(expected);
    }
  });

  it("合成客户 FAQ 可按高、中、低风险筛选", async () => {
    fixtures.faqs = Object.values(builtinCustomerData).flatMap(customer =>
      customer.faq.map(item => ({ ...item, customerName: customer.customer_profile.name }))
    ).map((item, index) => ({ ...item, id: index + 1, question: `演示筛选问题${index + 1}` }));
    await render(<FaqCenter />);
    const visibleCount = () => Array.from(host.querySelectorAll("span")).filter(item => item.textContent?.startsWith("演示筛选问题")).length;
    expect(visibleCount()).toBe(fixtures.faqs.length);
    const select = Array.from(host.querySelectorAll("select")).find(item => item.querySelector('option[value="high"]'))!;
    expect(select).toBeTruthy();
    for (const level of ["high", "medium", "low"]) {
      await act(async () => {
        select.value = level;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(visibleCount()).toBe(fixtures.faqs.filter(item => normalizeRiskLevel(item.risk) === level).length);
    }
  });

  it("FAQ 中心用 customerName 生成链接，不把 slug 当路由参数", async () => {
    fixtures.faqs = [{ id: 1, question: "如何报价", answer: "按模板报价", risk: "low", customerSlug: "demo-manufacturing", customerName: "演示制造企业", needsInternalConfirmation: false }];
    await render(<FaqCenter />);
    expect(customerHrefs()).toContain(ENCODED_NAME_PATH);
    expect(customerHrefs().some(href => href.includes("demo-manufacturing"))).toBe(false);
    expect(host.textContent).toContain("演示制造企业");
  });

  it("话术库用 customerName 生成链接", async () => {
    fixtures.tracks = [{ id: 1, scene: "首访", script: "先确认目标", type: "value_guidance", intent: "", risk: "", customerSlug: "demo-manufacturing", customerName: "演示制造企业" }];
    await render(<TalkTracks />);
    expect(customerHrefs()).toContain(ENCODED_NAME_PATH);
    expect(customerHrefs().some(href => href.includes("demo-manufacturing"))).toBe(false);
  });

  it("AI 机会页用 customerName 生成链接", async () => {
    fixtures.scenarios = [{ id: 1, scenario: "质检自动化", type: "explicit", priority: "P0", value: "", difficulty: "", risk: "", industry: "", customerSlug: "demo-manufacturing", customerName: "演示制造企业" }];
    await render(<Scenarios />);
    const expand = Array.from(host.querySelectorAll("button")).find(button => button.title === "展开");
    expect(expand).toBeTruthy();
    await act(async () => expand!.click());
    expect(customerHrefs()).toContain(ENCODED_NAME_PATH);
    expect(customerHrefs().some(href => href.includes("demo-manufacturing"))).toBe(false);
  });

  it("客户名称为空时不渲染客户详情链接", async () => {
    fixtures.faqs = [{ id: 2, question: "无客户问题", answer: "回答", risk: "low", customerSlug: "", customerName: "", needsInternalConfirmation: false }];
    await render(<FaqCenter />);
    expect(customerHrefs()).not.toContain("/customers/");
    expect(customerHrefs().some(href => href.startsWith("/customers/"))).toBe(false);

    await act(async () => root.unmount());
    root = createRoot(host);
    fixtures.tracks = [{ id: 2, scene: "", script: "无客户话术", type: "", intent: "", risk: "", customerSlug: "", customerName: "" }];
    await render(<TalkTracks />);
    expect(customerHrefs().some(href => href.startsWith("/customers/"))).toBe(false);

    await act(async () => root.unmount());
    root = createRoot(host);
    fixtures.scenarios = [{ id: 2, scenario: "无客户机会", type: "explicit", priority: "P1", value: "", difficulty: "", risk: "", industry: "", customerSlug: "", customerName: "" }];
    await render(<Scenarios />);
    const expand = Array.from(host.querySelectorAll("button")).find(button => button.title === "展开");
    expect(expand).toBeTruthy();
    await act(async () => expand!.click());
    expect(customerHrefs().some(href => href.startsWith("/customers/"))).toBe(false);
  });
});
