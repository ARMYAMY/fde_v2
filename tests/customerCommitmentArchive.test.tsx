// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  CommitmentSourceInput, CommitmentSourceResult, CommitmentSourceUnavailableReason, CustomerCommitmentArchive as CustomerCommitmentArchiveData,
} from "@contracts/customerCommitmentArchive";

const api = vi.hoisted(() => ({
  actor: { id: 2, role: "user" },
  archive: vi.fn(), source: vi.fn(), archiveOptions: vi.fn(), sourceOptions: vi.fn(),
}));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: api.actor }) }));
vi.mock("../src/providers/trpc", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return { trpc: { actionItem: {
    confirmedArchive: { useQuery: (input: { groupId: number }, options: object) => {
      api.archiveOptions(options);
      return useQuery({ queryKey: ["commitment-archive", input], queryFn: ({ signal }) => api.archive(input, signal), ...options });
    } },
    commitmentSource: { useQuery: (input: CommitmentSourceInput, options: object) => {
      api.sourceOptions(options);
      return useQuery({ queryKey: ["commitment-source", input], queryFn: ({ signal }) => api.source(input, signal), ...options });
    } },
  } } };
});

import CustomerCommitmentArchive from "../src/features/customer/CustomerCommitmentArchive";

const ref = { customerGroupId: 1, visitId: 2, batchId: 7, version: 3, taskId: 11, summaryId: 12 };
const sourceInput = { groupId: 1, itemId: 30, candidateId: 99 };
const queryOptions = { retry: false, staleTime: 0, gcTime: 0, trpc: { abortOnUnmount: true } };
const adoptedContent = "已确认提交正式验收清单";
const privateQuote = "仅原资料授权可读的完整引文";
const privateFileName = "受限原始会议纪要.txt";
const generatedText = "模型生成时保存的原始分析摘要";

function archiveData(groupId = 1): CustomerCommitmentArchiveData {
  return {
    groupId, unverifiedCount: 2, systemCount: 1,
    items: [{
      id: 30, version: 4, content: adoptedContent, owner: "customer", dueDate: "2027-05-20", status: "open", priority: "normal",
      adoptedBy: 2, adoptedAt: new Date("2026-12-18T02:00:00Z"),
      sources: [{ candidateId: 99, status: "available", decision: "accepted", operation: "create", reviewedBy: 2,
        reviewedAt: new Date("2026-12-18T02:00:00Z"), ref: { ...ref, customerGroupId: groupId } }],
      changes: [{ candidateId: 99, decision: "update", before: { content: "原已确认的清单范围", owner: "customer", dueDate: null },
        after: { content: adoptedContent, owner: "customer", dueDate: "2027-05-20" }, createdBy: 3, createdAt: new Date("2026-12-18T03:00:00Z") }],
    }],
  };
}
function unavailableArchive(reason: CommitmentSourceUnavailableReason): CustomerCommitmentArchiveData {
  const archive = archiveData();
  archive.items[0].sources = [{ candidateId: 99, status: "unavailable", reason }];
  return archive;
}
function sourceData(quote = privateQuote, fileName = privateFileName): CommitmentSourceResult {
  const content = `旧版会议原文\n${quote}。\n结束。`;
  const start = content.indexOf(quote);
  return {
    candidateId: 99, status: "available", ref, analysisVersion: 2,
    citation: { materialVersion: 3, quote, start, end: start + quote.length },
    material: { version: 3, content, fileName, participants: "合成参与人" },
    generatedSummary: {
      customerSnapshot: generatedText, newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对",
      commitments: { byUs: [], byCustomer: [{ content: "生成时的清单范围", dueDate: null, evidence: { quote },
        suggestedRole: "technical", suggestedPriority: "normal", suggestionReason: "当时的模型建议", existingItemId: null }] },
    },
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
async function waitForText(text: string) {
  await vi.waitFor(async () => { await flushQueries(); expect(document.body.textContent).toContain(text); });
}
async function render(groupId = 1) {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/customers/synthetic?groupId=1&view=overview"]}>
      <CustomerCommitmentArchive groupId={groupId} />
    </MemoryRouter>
  </QueryClientProvider>));
  await flushQueries();
}
function button(text: string) {
  const element = Array.from(document.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  if (!element) throw Error(`Missing button ${text}`);
  return element;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await flushQueries();
}
function sourceRegion() {
  return document.querySelector<HTMLElement>('[role="region"][aria-label="承诺来源原文"]');
}
function expectNoPrivateSource() {
  expect(sourceRegion()).toBeNull();
  expect(document.body.textContent).not.toContain(privateQuote);
  expect(document.body.textContent).not.toContain(privateFileName);
  expect(document.body.textContent).not.toContain(generatedText);
  expect(document.querySelector("pre")).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.actor = { id: 2, role: "user" };
  api.archive.mockReset().mockResolvedValue(archiveData());
  api.source.mockReset().mockResolvedValue(sourceData());
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await flushQueries();
  client.clear(); host.remove(); vi.restoreAllMocks();
});

it("shows confirmed values and the unverified count while reading source content only on demand", async () => {
  const archive = archiveData(), before = structuredClone(archive);
  api.archive.mockResolvedValue(archive);
  await render(); await waitForText(adoptedContent);
  expect(host.textContent).toContain("客户方 · 到期日 2027-05-20");
  expect(host.textContent).toContain("另有 2 条历史行动项尚缺内容采用依据。");
  expect(host.textContent).toContain("操作人 #3 · 覆盖");
  expect(host.textContent).toContain("原已确认的清单范围");
  expect(host.querySelectorAll("input,textarea")).toHaveLength(0);
  expect(api.archive).toHaveBeenCalledWith({ groupId: 1 }, expect.any(AbortSignal));
  expect(api.archiveOptions).toHaveBeenLastCalledWith(queryOptions);
  expect(api.source).not.toHaveBeenCalled();
  expectNoPrivateSource();
  expect(archive).toEqual(before);
});

it.each([
  ["forbidden", "当前无权查看此来源原资料"],
  ["source_missing", "来源拜访已不可用"],
  ["fixed_result_missing", "来源分析或材料版本不可用"],
  ["citation_unavailable", "此历史来源缺少可核验的原文定位"],
] as const)("explains an unavailable %s source without requesting raw data", async (reason, message) => {
  api.archive.mockResolvedValue(unavailableArchive(reason));
  await render(); await waitForText(adoptedContent);
  expect(host.textContent).toContain(message);
  expect(Array.from(host.querySelectorAll("button")).some(item => item.textContent?.includes("查看材料版本"))).toBe(false);
  expect(api.source).not.toHaveBeenCalled();
  expectNoPrivateSource();
});

it("reads a clicked authorized fixed source and rechecks it on every reopening", async () => {
  await render(); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源"); await waitForText(privateQuote);
  expect(api.source).toHaveBeenCalledWith(sourceInput, expect.any(AbortSignal));
  expect(api.sourceOptions).toHaveBeenLastCalledWith(queryOptions);
  expect(sourceRegion()?.querySelector("mark")?.textContent).toBe(privateQuote);
  expect(document.body.textContent).toContain(privateFileName);
  expect(document.querySelector("pre")?.textContent).toContain(generatedText);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe("承诺采用来源");
  const trigger = button("查看材料版本 3 来源");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.getAttribute("aria-controls")).toBe(dialog.id);
  expect(host.getAttribute("aria-hidden")).toBe("true");
  expect(dialog.contains(document.activeElement)).toBe(true);
  const link = Array.from(document.querySelectorAll("a")).find(item => item.textContent === "打开固定分析核对页")!;
  expect(link.getAttribute("href")).toContain("taskId=11");
  expect(link.getAttribute("href")).toContain("resultId=12");
  await click("关闭");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expectNoPrivateSource();
  await click("查看材料版本 3 来源"); await waitForText(privateQuote);
  expect(api.source).toHaveBeenCalledTimes(2);
});

it.each(["unavailable", "error"] as const)("hides old raw content during a fresh check and after %s permission refusal", async refusal => {
  await render(); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源"); await waitForText(privateQuote);
  const next = deferred<CommitmentSourceResult>();
  api.source.mockReturnValueOnce(refusal === "error" ? next.promise.then(() => { throw Error("当前账号已无原资料读取资格"); }) : next.promise);
  let refresh!: Promise<void>;
  await act(async () => { refresh = client.invalidateQueries({ queryKey: ["commitment-source"] }); });
  await flushQueries();
  expect(document.body.textContent).toContain("正在核验来源权限并读取原版本");
  expectNoPrivateSource();
  await act(async () => { next.resolve({ candidateId: 99, status: "unavailable", reason: "forbidden" }); await refresh; });
  await waitForText(refusal === "error" ? "当前账号已无原资料读取资格" : "当前无权查看此来源原资料");
  expectNoPrivateSource();
});

it("discards a closed source request and waits for the newly authorized reopening", async () => {
  const old = deferred<CommitmentSourceResult>(), current = deferred<CommitmentSourceResult>();
  api.source.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  await render(); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源");
  const oldSignal = api.source.mock.calls[0][1] as AbortSignal;
  await click("关闭");
  expect(oldSignal.aborted).toBe(true);
  await click("查看材料版本 3 来源");
  await act(async () => old.resolve(sourceData())); await flushQueries();
  expectNoPrivateSource();
  await act(async () => current.resolve(sourceData("重新授权后读到的固定引文", "重新授权.txt")));
  await waitForText("重新授权后读到的固定引文");
  expect(document.body.textContent).toContain("重新授权.txt");
  expect(document.body.textContent).not.toContain(privateFileName);
  expect(api.source).toHaveBeenCalledTimes(2);
});

it("unmounts a source whose archive permission becomes unavailable and ignores its delayed result", async () => {
  const old = deferred<CommitmentSourceResult>();
  api.source.mockReturnValueOnce(old.promise);
  await render(); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源");
  const oldSignal = api.source.mock.calls[0][1] as AbortSignal;
  api.archive.mockResolvedValueOnce(unavailableArchive("forbidden"));
  await act(async () => { await client.invalidateQueries({ queryKey: ["commitment-archive"] }); });
  await waitForText("当前无权查看此来源原资料");
  expect(oldSignal.aborted).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => old.resolve(sourceData())); await flushQueries();
  expectNoPrivateSource();
});

it("clears the old user's dialog and rejects its delayed data when the same customer is opened by another user", async () => {
  const old = deferred<CommitmentSourceResult>(), newArchive = deferred<CustomerCommitmentArchiveData>();
  api.source.mockReturnValueOnce(old.promise).mockResolvedValue(sourceData("新账号重新授权的引文", "新账号.txt"));
  await render(); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源");
  const oldSignal = api.source.mock.calls[0][1] as AbortSignal;
  api.archive.mockReturnValueOnce(newArchive.promise);
  api.actor = { id: 3, role: "user" };
  await render();
  expect(oldSignal.aborted).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expectNoPrivateSource();
  await act(async () => newArchive.resolve(archiveData())); await waitForText(adoptedContent);
  await click("查看材料版本 3 来源"); await waitForText("新账号重新授权的引文");
  await act(async () => old.resolve(sourceData())); await flushQueries();
  expect(sourceRegion()?.textContent).toContain("新账号重新授权的引文");
  expect(document.body.textContent).not.toContain(privateQuote);
  expect(document.body.textContent).not.toContain(privateFileName);
  expect(api.archive).toHaveBeenCalledTimes(2);
  expect(api.source).toHaveBeenCalledTimes(2);
});

it("shows the empty archive and removes former confirmed values when master read access is refused", async () => {
  api.archive.mockResolvedValueOnce({ groupId: 1, items: [], unverifiedCount: 0, systemCount: 0 });
  await render(); await waitForText("暂无已采用承诺。");
  expect(api.source).not.toHaveBeenCalled();
  await act(async () => { await client.invalidateQueries({ queryKey: ["commitment-archive"] }); });
  await waitForText(adoptedContent);
  api.archive.mockRejectedValueOnce(Error("暂无该客户主档的查看权限"));
  await act(async () => { await client.invalidateQueries({ queryKey: ["commitment-archive"] }); });
  await waitForText("暂无该客户主档的查看权限");
  expect(host.querySelector('[aria-label="客户累计承诺"]')).toBeNull();
  expect(host.textContent).not.toContain(adoptedContent);
  expectNoPrivateSource();
  await click("重新读取"); await waitForText(adoptedContent);
});
