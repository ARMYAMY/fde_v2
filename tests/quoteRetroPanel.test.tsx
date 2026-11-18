// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Sample = {
  id: number; project: string; quotedDays: number; actualDays: number; note: string | null;
  quoteId: number | null; revisionNo: number | null;
  baselineSource: "legacy_unknown" | "builder_snapshot" | "manual";
  uncalibratedDays: number | null; appliedBoost: number | null; baselineNote: string | null;
  confirmed: boolean; eligible: boolean; eligibilityReason: string | null;
};
const api = vi.hoisted(() => ({
  samples: [] as unknown[], profiles: [] as unknown[], calibratedBoost: 1,
  add: vi.fn(), confirm: vi.fn(), remove: vi.fn(), calibrate: vi.fn(), invalidate: vi.fn(),
}));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ quote: { retro: { list: { invalidate: api.invalidate } } } }),
    quote: { retro: {
      list: { useQuery: () => ({ data: { samples: api.samples, profiles: api.profiles, calibratedBoost: api.calibratedBoost }, error: null }) },
      add: { useMutation: (options?: { onSuccess?: () => void }) => ({ isPending: false, error: null, mutate: (input: unknown) => { api.add(input); options?.onSuccess?.(); } }) },
      confirm: { useMutation: () => ({ isPending: false, mutate: (input: unknown) => api.confirm(input) }) },
      remove: { useMutation: () => ({ isPending: false, mutate: (input: unknown) => api.remove(input) }) },
      calibrate: { useMutation: () => ({ isPending: false, data: undefined, error: null, mutate: () => api.calibrate() }) },
    } },
  },
}));

import { QuoteRetroPanel } from "../src/components/quote/QuoteRetroPanel";
import { AppProviders } from "./support/AppProviders";

let host: HTMLDivElement;
let root: Root;
const sample = (patch: Partial<Sample>): Sample => ({
  id: 1, project: "知识库交付", quotedDays: 20, actualDays: 30, note: null, quoteId: 5, revisionNo: 0,
  baselineSource: "builder_snapshot", uncalibratedDays: 20, appliedBoost: 1, baselineNote: null,
  confirmed: true, eligible: true, eligibilityReason: null, ...patch,
});

async function render(node: ReactNode) { await act(async () => { root.render(<AppProviders>{node}</AppProviders>); }); }
function button(text: string | RegExp): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(candidate => {
    const content = candidate.textContent?.trim() ?? "";
    return typeof text === "string" ? content === text : text.test(content);
  });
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
  api.samples = []; api.profiles = []; api.calibratedBoost = 1;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("结项复盘面板的可学习边界", () => {
  it("已确认且可追溯的样本显示参与学习，待确认样本给确认入口，旧记录不可确认", async () => {
    api.samples = [
      sample({ id: 1, confirmed: true, eligible: true }),
      sample({ id: 2, confirmed: false, eligible: false, eligibilityReason: "待管理员确认实际工时、范围一致及基准口径后参与学习" }),
      sample({ id: 3, baselineSource: "legacy_unknown", uncalibratedDays: null, confirmed: true, eligible: false, eligibilityReason: "旧记录没有可追溯基线" }),
    ];
    await render(<QuoteRetroPanel quoteId={5} revisionNo={0} canManage />);
    expect(host.textContent).toContain("已参与学习");
    expect(host.textContent).toContain("待确认：核对实际工时与范围后确认");
    expect(host.textContent).toContain("旧记录·基准未知");
    expect(Array.from(host.querySelectorAll("button")).filter(node => node.textContent?.trim() === "确认")).toHaveLength(1);
    await click(button("确认"));
    expect(api.confirm).toHaveBeenCalledWith({ id: 2 });
  });

  it("人工改过工作量的版本可用手动基准录入，且必须填齐基准原因", async () => {
    await render(<QuoteRetroPanel quoteId={5} revisionNo={1} canManage />);
    expect(button("+ 录入并确认").disabled).toBe(false);
    const checkbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await click(checkbox);
    expect(button("+ 录入并确认").disabled).toBe(true);
    await fill(host.querySelector('[aria-label="手动未校准人天"]') as HTMLInputElement, "18");
    await fill(host.querySelector('[aria-label="手动当时校准系数"]') as HTMLInputElement, "1.2");
    expect(button("+ 录入并确认").disabled).toBe(true);
    await fill(host.querySelector('[aria-label="手动基准原因"]') as HTMLInputElement, "客户追加权限模块，原估算不可比");
    expect(button("+ 录入并确认").disabled).toBe(false);
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(api.add).toHaveBeenCalledWith(expect.objectContaining({
      quoteId: 5, revisionNo: 1, actualDays: 25, confirmed: true,
      manualBaseline: { uncalibratedDays: 18, appliedBoost: 1.2, reason: "客户追加权限模块，原估算不可比" },
    }));
  });

  it("没有当前报价版本时禁用录入并提示先打开版本", async () => {
    await render(<QuoteRetroPanel quoteId={5} revisionNo={null} canManage />);
    expect(host.textContent).toContain("请先打开一个报价版本再录入");
    expect(button("+ 录入并确认").disabled).toBe(true);
  });

  it("按估算分组展示已发布校准，样本不足时明确显示未启用", async () => {
    api.profiles = [
      { profileKey: "builder-ai-v2:custom", boost: 1.5, samples: 3, ready: true, avgDeviation: 1.5, version: "calibration-a" },
      { profileKey: "builder-ai-v2:training", boost: 1, samples: 1, ready: false, avgDeviation: 1.4, version: "calibration-b" },
    ];
    await render(<QuoteRetroPanel quoteId={5} revisionNo={0} canManage />);
    expect(host.textContent).toContain("builder-ai-v2:custom");
    expect(host.textContent).toContain("1.50x");
    expect(host.textContent).toContain("样本不足，保留原始估算");
  });
});
