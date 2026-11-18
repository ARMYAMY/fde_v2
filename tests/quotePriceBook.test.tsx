// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPriceBookRules, type PriceBookRules } from "../contracts/quote";

const api = vi.hoisted(() => ({
  navigate: vi.fn(), saveBook: vi.fn(), activateBook: vi.fn(), invalidate: vi.fn(), refetch: vi.fn(),
  isAdmin: true,
  catalogs: [] as unknown[],
}));
vi.mock("react-router", () => ({ useNavigate: () => api.navigate }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: api.isAdmin }) }));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ quote: { preview: { invalidate: api.invalidate } } }),
    quote: {
      catalogs: {
        list: { useQuery: () => ({ data: api.catalogs, isLoading: false, error: null, refetch: api.refetch }) },
        save: { useMutation: () => ({ isPending: false, mutateAsync: async (input: unknown) => { api.saveBook(input); return { id: 9 }; } }) },
        activate: { useMutation: () => ({ isPending: false, mutateAsync: async (input: unknown) => { api.activateBook(input); return { success: true }; } }) },
      },
    },
  },
}));

import QuotePriceBook from "../src/pages/QuotePriceBook";
import { AppProviders } from "./support/AppProviders";

const rules = defaultPriceBookRules();
rules.laborRoles = [
  { key: "solution_architect", name: "解决方案架构师", description: "方案设计", dailyRate: 2000, costDailyRate: 1000 },
  { key: "developer", name: "开发工程师", dailyRate: 1200, costDailyRate: 500 },
];
let host: HTMLDivElement;
let root: Root;

async function render() { await act(async () => { root.render(<AppProviders><QuotePriceBook /></AppProviders>); }); }
function button(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(candidate => candidate.textContent?.trim().startsWith(text));
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function fill(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.isAdmin = true;
  api.catalogs = [{ id: 3, name: "FDE 标准价目表", version: 3, status: "active", contentHash: "hash-3", activatedAt: new Date(), rulesJson: rules }];
  api.refetch.mockResolvedValue(undefined);
  api.invalidate.mockResolvedValue(undefined);
  api.activateBook.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("价目表独立页", () => {
  it("展示角色对外单价、内部成本与标准毛利率，保存后启用新版本", async () => {
    await render();
    expect(host.textContent).toContain("角色费率");
    expect(host.textContent).toContain("标准毛利率");
    const rate = host.querySelector('[aria-label="第 1 个角色对外单价"]') as HTMLInputElement;
    expect(rate.value).toBe("2000");
    expect(host.textContent).toContain("50.0%");
    await fill(rate, "2400");
    expect(host.textContent).toContain("58.3%");
    await click(button("保存并启用"));
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存并启用"));
    const saved = api.saveBook.mock.calls[0][0] as { rules: PriceBookRules };
    expect(saved.rules.laborRoles[0].dailyRate).toBe(2400);
    expect(saved.rules.laborRoles[0].costDailyRate).toBe(1000);
    expect(api.activateBook).toHaveBeenCalledWith({ priceBookId: 9 });
  });

  it("非管理员只读，不出现保存按钮", async () => {
    api.isAdmin = false;
    await render();
    expect(host.textContent).toContain("当前为只读视图");
    expect(Array.from(document.querySelectorAll("button")).some(candidate => candidate.textContent?.includes("保存并启用"))).toBe(false);
  });

  it("历史版本收成一行入口，点开后可查看任一版本的费率与红线", async () => {
    const activeRules = structuredClone(rules);
    const v2Rules = structuredClone(rules);
    v2Rules.laborRoles = [{ key: "v2-role", name: "历史版本角色乙", dailyRate: 2200, costDailyRate: 1100 }];
    const v1Rules = structuredClone(rules);
    v1Rules.laborRoles = [{ key: "v1-role", name: "历史版本角色甲", dailyRate: 1500, costDailyRate: 700 }];
    api.catalogs = [
      { id: 3, name: "FDE 标准价目表", version: 3, status: "active", contentHash: "hash-3", activatedAt: new Date("2026-11-16T10:00:00"), createdAt: new Date("2026-11-16T09:50:00"), note: null, rulesJson: activeRules },
      { id: 2, name: "FDE 标准价目表", version: 2, status: "retired", contentHash: "hash-2", activatedAt: new Date("2026-11-15T18:00:00"), createdAt: new Date("2026-11-15T17:50:00"), note: "更新角色费率与核算参数", rulesJson: v2Rules },
      { id: 1, name: "FDE 标准价目表", version: 1, status: "retired", contentHash: "hash-1", activatedAt: new Date("2026-11-14T09:00:00"), createdAt: new Date("2026-11-14T08:50:00"), note: null, rulesJson: v1Rules },
    ];
    await render();
    // 页面上不再铺开历史列表，只保留一行入口；历史角色只在对话框里出现。
    expect(host.textContent).not.toContain("历史版本角色乙");
    expect(host.textContent).toContain("共 3 份");
    expect(host.textContent).toContain("上一版 v2");
    await click(button("查看历史版本"));

    // 默认展示上一版：角色与单价都是历史值。
    expect(document.body.textContent).toContain("v2");
    expect(document.body.textContent).toContain("历史版本角色乙");
    expect(document.body.textContent).toContain("¥2,200");

    // 点 v1 后快照切到 v1 的角色与单价。
    const v1 = Array.from(document.querySelectorAll("button")).find(candidate => candidate.textContent?.trim().startsWith("v1"));
    if (!v1) throw new Error("Missing history version button: v1");
    await click(v1);
    expect(document.body.textContent).toContain("历史版本角色甲");
    expect(document.body.textContent).toContain("¥1,500");

    // 以此为底稿后，编辑器切到 v1 并在页面上提示当前查看的是历史版本。
    await click(button("以此为底稿"));
    expect(host.textContent).toContain("正在查看 v1 历史版本");
    const rate = host.querySelector('[aria-label="第 1 个角色对外单价"]') as HTMLInputElement;
    expect(rate.value).toBe("1500");
  });
});
