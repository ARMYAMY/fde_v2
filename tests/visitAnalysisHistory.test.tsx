// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  actor: { id: 2, role: "user" },
  list: vi.fn(), get: vi.fn(), listOptions: vi.fn(), getOptions: vi.fn(),
}));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: api.actor }) }));
vi.mock("../src/providers/trpc", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return { trpc: { visitAnalysisHistory: {
    list: { useQuery: (input: { visitId: number }, options: object) => {
      api.listOptions(options);
      return useQuery({ queryKey: ["history-list", input], queryFn: ({ signal }) => api.list(input, signal), ...options });
    } },
    get: { useQuery: (input: { visitId: number; summaryId: number }, options: object) => {
      api.getOptions(options);
      return useQuery({ queryKey: ["history-get", input], queryFn: ({ signal }) => api.get(input, signal), ...options });
    } },
  } } };
});

import { VisitAnalysisHistory } from "../src/features/knowledge-pack/VisitAnalysisHistory";

const versions = [
  { summaryId: 12, analysisVersion: 2, materialVersion: 4, createdAt: "2026-12-02T00:00:00Z" },
  { summaryId: 11, analysisVersion: 1, materialVersion: 3, createdAt: "2026-12-01T00:00:00Z" },
];
function snapshot(summaryId = 11, visitId = 2) {
  const version = versions.find(row => row.summaryId === summaryId)!;
  return {
    ...version, visitId, customerGroupId: 1,
    summary: { customerSnapshot: `分析 ${summaryId} 当时的客户摘要`, stageSuggestion: "需求核对",
      newNeeds: [], attitudeChanges: [], riskSignals: [], commitments: { byCustomer: [], byUs: [] } },
    delta: null,
    candidates: [
      { id: "need:0", category: "need", content: "需求候选", evidence: { materialVersion: version.materialVersion, quote: "客户希望保留订单编号", start: 3, end: 14 } },
      { id: "attitude:0", category: "attitude", content: "愿意试用", person: "合成联系人", evidence: null },
      { id: "risk:0", category: "risk", content: "系统停用风险", evidence: null },
      { id: "commitment:customer:0", category: "commitment", content: "客户提供清单", owner: "customer", dueDate: "2026-12-25", evidence: null },
      { id: "commitment:us:0", category: "commitment", content: "我方安排演示", owner: "us", dueDate: null, evidence: null },
    ],
  };
}

let host: HTMLDivElement, root: Root, client: QueryClient;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function flushQueries() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function waitForHistory(text: string) {
  await vi.waitFor(async () => {
    await flushQueries();
    expect(client.isFetching()).toBe(0);
    expect(host.querySelector('[aria-label="历史分析详情"]')?.textContent).toContain(text);
  });
}
function CurrentLocation() {
  const location = useLocation();
  return <output aria-label="当前地址参数">{location.search}</output>;
}
async function render(visitId = 2, search = "?groupId=1&visit=original&materialBatch=7", routerKey = "initial") {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <MemoryRouter key={routerKey} initialEntries={[`/customers/synthetic${search}`]}>
      <VisitAnalysisHistory visitId={visitId} /><CurrentLocation />
    </MemoryRouter>
  </QueryClientProvider>));
  await flushQueries();
}
async function choose(summaryId: number | "") {
  const select = host.querySelector("select")!;
  await act(async () => {
    select.value = String(summaryId);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flushQueries();
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  await act(async () => button.click());
  await flushQueries();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.actor = { id: 2, role: "user" };
  api.list.mockReset().mockResolvedValue(versions);
  api.get.mockReset().mockImplementation(async (input: { visitId: number; summaryId: number }) => snapshot(input.summaryId, input.visitId));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear(); host.remove(); vi.restoreAllMocks();
});

it("requires an explicit server-listed version and presents immutable typed candidates and quotes as read-only content", async () => {
  const saved = snapshot(), before = structuredClone(saved);
  api.get.mockResolvedValue(saved);
  await render();
  const select = host.querySelector("select")!;
  expect(host.querySelector(`label[for="${select.id}"]`)?.textContent).toBe("选择分析版本");
  expect(select.value).toBe("");
  expect(Array.from(select.options).map(option => option.textContent)).toEqual([
    "请选择分析版本", "分析版本 2 · 材料版本 4", "分析版本 1 · 材料版本 3",
  ]);
  expect(api.get).not.toHaveBeenCalled();
  await choose(11);
  expect(api.list).toHaveBeenCalledWith({ visitId: 2 }, expect.any(AbortSignal));
  expect(api.get).toHaveBeenCalledWith({ visitId: 2, summaryId: 11 }, expect.any(AbortSignal));
  expect(api.listOptions).toHaveBeenLastCalledWith({ retry: false, staleTime: 0, gcTime: 0, trpc: { abortOnUnmount: true } });
  expect(api.getOptions).toHaveBeenLastCalledWith({ retry: false, staleTime: 0, gcTime: 0, trpc: { abortOnUnmount: true } });
  expect(host.querySelector('[aria-label="历史分析详情"]')?.textContent).toContain("分析版本 1 · 材料版本 3");
  expect(host.textContent).toContain("分析 11 当时的客户摘要");
  expect(Array.from(host.querySelectorAll("h4")).map(heading => heading.textContent)).toEqual(["新增需求", "态度变化", "风险信号", "拜访承诺"]);
  expect(host.querySelector("blockquote")?.textContent).toBe("客户希望保留订单编号");
  expect(host.textContent).toContain("原文引文 · 材料版本 3");
  expect(host.textContent).toContain("合成联系人");
  expect(host.textContent).toContain("截止日期 2026-12-25");
  expect(host.textContent).toContain("未记录截止日期");
  expect(host.querySelectorAll("[data-candidate-id]")).toHaveLength(5);
  expect(host.querySelectorAll("input, textarea, pre")).toHaveLength(0);
  expect(saved).toEqual(before);
  expect(host.querySelector("output")?.textContent).toBe("?groupId=1&visit=original&materialBatch=7&analysis=11");
  await choose("");
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  expect(api.get).toHaveBeenCalledOnce();
  expect(host.querySelector("output")?.textContent).toBe("?groupId=1&visit=original&materialBatch=7");
});

it("preserves optional opportunity and delta fields in the saved analysis disclosure", async () => {
  const saved = { ...snapshot(), delta: { overallTrend: "持平", nextFocus: ["保留当时关注点"] } };
  api.get.mockResolvedValue({ ...saved, summary: { ...saved.summary, opportunitySignals: { nextAction: "当时的下一步行动" } } });
  await render(); await choose(11);
  expect(host.querySelector("details pre")?.textContent).toContain("保留当时关注点");
  expect(host.querySelector("details pre")?.textContent).toContain("当时的下一步行动");
});

it("ignores an older result that arrives after another history version was selected", async () => {
  const old = deferred<ReturnType<typeof snapshot>>();
  api.get.mockImplementation((input: { summaryId: number }) => input.summaryId === 11 ? old.promise : Promise.resolve(snapshot(12)));
  await render(); await choose(11);
  expect(host.textContent).toContain("正在读取所选分析");
  await choose(12);
  expect(host.textContent).toContain("分析 12 当时的客户摘要");
  await act(async () => old.resolve(snapshot(11)));
  await flushQueries();
  expect(host.textContent).not.toContain("分析 11 当时的客户摘要");
  expect(host.textContent).toContain("分析 12 当时的客户摘要");
});

it("clears the previous visit's selection and result before loading another visit", async () => {
  await render(); await choose(11);
  const next = deferred<typeof versions>();
  api.list.mockImplementation((input: { visitId: number }) => input.visitId === 9 ? next.promise : Promise.resolve(versions));
  await render(9);
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  expect(host.textContent).not.toContain("分析 11 当时的客户摘要");
  await act(async () => next.resolve([versions[0]]));
  await flushQueries();
  expect(host.querySelector("select")?.value).toBe("");
  expect(api.get).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("当前拜访下未找到所选分析");
  await choose(12);
  expect(api.get).toHaveBeenLastCalledWith({ visitId: 9, summaryId: 12 }, expect.any(AbortSignal));
});

it.each([{ id: 3, role: "user" }, { id: 2, role: "admin" }])("clears content and refetches on account or role changes to %j", async actor => {
  await render(); await choose(11);
  const next = deferred<typeof versions>();
  api.list.mockReturnValue(next.promise);
  api.actor = actor;
  await render();
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  expect(host.querySelector("select")).toBeNull();
  expect(host.textContent).not.toContain("分析 11 当时的客户摘要");
  await act(async () => next.resolve(versions));
  await waitForHistory("分析 11 当时的客户摘要");
  expect(host.querySelector("select")?.value).toBe("11");
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.get).toHaveBeenCalledTimes(2);
});

it("keeps the selected analysis in the URL across a fresh router and preserves other customer parameters", async () => {
  await render(); await choose(11);
  const search = host.querySelector("output")!.textContent!;
  await render(2, search, "refreshed-router");
  await waitForHistory("分析 11 当时的客户摘要");
  expect(host.querySelector("select")?.value).toBe("11");
  expect(host.textContent).toContain("分析 11 当时的客户摘要");
  expect(host.querySelector("output")?.textContent).toBe("?groupId=1&visit=original&materialBatch=7&analysis=11");
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.get).toHaveBeenCalledTimes(2);
});

it.each(["analysis=99", "analysis=11x", "analysis=0", "analysis=9007199254740992", "analysis=11&analysis=12"])("rejects a history URL outside the current server list or input contract (%s)", async search => {
  await render(2, `?groupId=1&${search}`);
  expect(host.querySelector("select")?.value).toBe("");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("当前拜访下未找到所选分析");
  expect(api.get).not.toHaveBeenCalled();
  await choose(12);
  expect(host.querySelector("output")?.textContent).toBe("?groupId=1&analysis=12");
  expect(host.textContent).toContain("分析 12 当时的客户摘要");
});

it("discards an old account's delayed response while re-reading the same URL for the new account", async () => {
  const old = deferred<ReturnType<typeof snapshot>>();
  const authorized = snapshot();
  authorized.summary.customerSnapshot = "新账号重新授权读取的结果";
  api.get.mockReturnValueOnce(old.promise).mockResolvedValueOnce(authorized);
  await render(); await choose(11);
  const oldSignal = api.get.mock.calls[0][1] as AbortSignal;
  api.actor = { id: 3, role: "user" };
  await render();
  await waitForHistory("新账号重新授权读取的结果");
  expect(oldSignal.aborted).toBe(true);
  expect(host.textContent).toContain("新账号重新授权读取的结果");
  await act(async () => old.resolve(snapshot()));
  await flushQueries();
  expect(host.textContent).not.toContain("分析 11 当时的客户摘要");
  expect(host.textContent).toContain("新账号重新授权读取的结果");
});

it("rechecks permission on refetch, hides previously visible content after refusal and supports an explicit retry", async () => {
  await render(); await choose(11);
  api.get.mockRejectedValueOnce(Error("无权查看该拜访的原始资料"));
  await act(async () => { await client.invalidateQueries({ queryKey: ["history-get"] }); });
  await flushQueries();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("无权查看该拜访的原始资料");
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  await click("重新读取所选分析");
  expect(host.textContent).toContain("分析 11 当时的客户摘要");
  expect(api.get).toHaveBeenCalledTimes(3);
});

it("shows empty history and legacy candidates without inventing source references", async () => {
  api.list.mockResolvedValueOnce([]);
  await render();
  expect(host.textContent).toContain("这次拜访暂无已保留的分析记录。");
  expect(api.get).not.toHaveBeenCalled();
  await act(async () => { await client.invalidateQueries({ queryKey: ["history-list"] }); });
  await flushQueries();
  api.get.mockResolvedValueOnce({ ...snapshot(), candidates: [{ id: "need:0", category: "need", content: "历史候选", evidence: null }] });
  await choose(11);
  expect(host.textContent).toContain("历史候选");
  expect(host.textContent).toContain("此候选未记录可定位的原文引文。");
  expect(host.querySelector("blockquote")).toBeNull();
});

it("shows list errors with a retry and clears old versions when list access is revoked", async () => {
  api.list.mockRejectedValueOnce(Error("历史分析读取失败"));
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("历史分析读取失败");
  await click("重新读取历史分析");
  await choose(11);
  api.list.mockRejectedValueOnce(Error("当前账号已无读取资格"));
  await act(async () => { await client.invalidateQueries({ queryKey: ["history-list"] }); });
  await flushQueries();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("当前账号已无读取资格");
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  expect(host.querySelector("select")).toBeNull();
});

it("rejects a mismatched result instead of showing another visit or analysis", async () => {
  api.get.mockResolvedValueOnce(snapshot(12, 9));
  await render(); await choose(11);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("未找到所选历史分析，请重新选择。");
  expect(host.querySelector('[aria-label="历史分析详情"]')).toBeNull();
  expect(host.textContent).not.toContain("分析 12 当时的客户摘要");
});
