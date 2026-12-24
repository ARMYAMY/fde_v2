// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  directory: { data: undefined as { id: number; name: string; industry: string | null; visits?: object[] }[] | undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() },
  process: vi.fn(async (_text: string, _metadata: Record<string, unknown>) => '{"customer_summary":"虚构摘要"}'),
  save: vi.fn(async (_input: Record<string, unknown>) => ({ analysisTaskId: null })),
}));
vi.mock("react-router", () => ({
  useLocation: () => ({ state: null, search: "" }),
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", role: "member" } }) }));
vi.mock("../src/hooks/useAiServiceStatus", () => ({ useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false }) }));
vi.mock("../src/lib/senseaudio", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/senseaudio")>(), processTranscript: api.process,
}));
vi.mock("../src/providers/trpc", () => ({ trpc: {
  useUtils: () => ({}),
  customerGroup: { directory: { useQuery: () => api.directory } },
  customer: { createFromPack: { useMutation: () => ({ mutateAsync: api.save }) } },
} }));

import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

const key = "fde_generate_state:1";
const groups = [
  { id: 10, name: "虚构制造客户", industry: "制造业", visits: [{ visitPurpose: "旧拜访目的", visitAt: "2020-01-01", meetingContext: "旧参与人" }] },
  { id: 20, name: "虚构无行业客户", industry: null, visits: [] },
  { id: 30, name: "虚构历史客户", industry: "历史自定义行业", visits: [{}] },
];
let host: HTMLDivElement, root: Root;
async function render() { await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>)); }
async function refresh() { await act(async () => root.unmount()); root = createRoot(host); await render(); }
function select(index: number) { return host.querySelectorAll("select")[index] as HTMLSelectElement; }
async function choose(index: number, value: string) {
  await act(async () => { select(index).value = value; select(index).dispatchEvent(new Event("change", { bubbles: true })); });
}
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === text);
  if (!button) throw Error(`Missing button: ${text}`);
  await act(async () => { button.click(); });
}
function draft() { return JSON.parse(localStorage.getItem(key)!); }
function newName() { return host.querySelector('[aria-label="新客户名称"]') as HTMLInputElement; }

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(api.directory, { data: groups, isLoading: false, isError: false, isFetching: false });
  localStorage.clear();
  localStorage.setItem(key, JSON.stringify({ mode: "text", textInput: "虚构的本次拜访正文", visitNumber: 3,
    visitPurpose: "本次目的", participants: "本次参与人", visitAt: "2025-04-03T10:20" }));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); });

describe("#84 已有客户资料回填", () => {
  it("目录省略受限客户拜访时仍可选择公开名称行业，且不显示拜访次数", async () => {
    api.directory.data = [...groups, { id: 40, name: "虚构受限客户", industry: "教育" }];
    await render();
    expect(select(0).querySelector('option[value="40"]')?.textContent).toBe("虚构受限客户");
    expect(select(0).querySelector('option[value="10"]')?.textContent).toBe("虚构制造客户（已有 1 次拜访）");
    await choose(0, "40");
    expect(select(1).value).toBe("教育");
    expect(draft()).toMatchObject({ customerGroupId: 40, customerName: "虚构受限客户", customerIndustry: "教育",
      visitPurpose: "本次目的", participants: "本次参与人" });
  });

  it("选择时带出名称行业，保留本次拜访并把用户手改行业绑定到所选客户保存", async () => {
    await render();
    await choose(0, "10");
    expect(select(1).value).toBe("制造业");
    expect(draft()).toMatchObject({ customerGroupId: 10, customerName: "虚构制造客户", customerIndustry: "制造业",
      visitPurpose: "本次目的", participants: "本次参与人", visitAt: "2025-04-03T10:20", visitNumber: 3 });
    await choose(1, "金融业");
    await click("使用 AI 生成客户知识包");
    expect(api.process.mock.calls[0][1]).toMatchObject({ customerName: "虚构制造客户", customerIndustry: "金融业", visitPurpose: "本次目的", participants: "本次参与人" });
    await click("保存到客户知识库");
    expect(api.save.mock.calls[0][0]).toMatchObject({ customerGroupId: 10, name: "虚构制造客户", industry: "金融业", visitPurpose: "本次目的", visitNumber: 3 });
  });

  it("A→无行业B→新客户清除名称行业串值，缺行业仍遵守 #92 必填语义", async () => {
    await render();
    await choose(0, "10");
    await choose(1, "金融业");
    await choose(0, "20");
    expect(select(1).value).toBe("");
    expect(draft()).toMatchObject({ customerGroupId: 20, customerName: "虚构无行业客户", customerIndustry: "" });
    expect(Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === "使用 AI 生成客户知识包")?.disabled).toBe(true);
    await click("使用 AI 生成客户知识包");
    expect(api.process).not.toHaveBeenCalled();
    await choose(1, "教育");
    await choose(0, "__new__");
    expect(newName().value).toBe("");
    expect(select(1).value).toBe("");
    await fill(newName(), "虚构新客户");
    expect(draft()).toMatchObject({ customerGroupId: null, customerName: "虚构新客户", customerIndustry: "", visitPurpose: "本次目的", participants: "本次参与人" });
  });

  it("历史非枚举行业可见可改，刷新和目录再请求均不覆盖手动行业", async () => {
    await render();
    await choose(0, "30");
    expect(select(1).value).toBe("历史自定义行业");
    expect(select(1).selectedOptions[0].textContent).toBe("历史自定义行业");
    await refresh();
    expect(select(1).value).toBe("历史自定义行业");
    await choose(1, "教育");
    api.directory.data = groups.map(group => ({ ...group, industry: "采矿业" }));
    await render();
    await refresh();
    expect(select(0).value).toBe("30");
    expect(select(1).value).toBe("教育");
    expect(draft()).toMatchObject({ customerName: "虚构历史客户", customerIndustry: "教育" });
    await choose(0, "10");
    expect(select(1).value).toBe("采矿业");
    await choose(0, "__new__");
    expect(select(1).value).toBe("");
  });

  it.each([null, 10])("目录迟到时不会覆写已恢复客户/手改行业 (group=%s)", async customerGroupId => {
    localStorage.setItem(key, JSON.stringify({ customerGroupId, customerName: "恢复的手工名称", customerIndustry: "恢复的手工行业" }));
    api.directory.data = undefined; api.directory.isLoading = true;
    await render();
    expect(host.textContent).toContain("正在加载已有客户");
    expect(select(0).value).toBe(customerGroupId === null ? "__new__" : "10");
    if (customerGroupId !== null) expect(select(0).selectedOptions[0].textContent).toContain("恢复的手工名称");
    expect(select(1).value).toBe("恢复的手工行业");
    if (customerGroupId === null) await fill(newName(), "加载期间手动名称");
    api.directory.data = groups; api.directory.isLoading = false;
    await render();
    expect(select(1).value).toBe("恢复的手工行业");
    if (customerGroupId === null) expect(newName().value).toBe("加载期间手动名称");
    else expect(select(0).value).toBe("10");
    expect(draft().customerName).toBe(customerGroupId === null ? "加载期间手动名称" : "恢复的手工名称");
  });

  it("目录失败可重试，失败与重试不清空新客户手工信息", async () => {
    api.directory.isError = true; api.directory.data = undefined;
    await render();
    await fill(newName(), "虚构手工客户");
    await choose(1, "制造业");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("当前无法加载已有客户");
    await click("重新加载");
    expect(api.directory.refetch).toHaveBeenCalledOnce();
    api.directory.isError = false; api.directory.data = groups;
    await render();
    expect(newName().value).toBe("虚构手工客户");
    expect(select(1).value).toBe("制造业");
  });
});
