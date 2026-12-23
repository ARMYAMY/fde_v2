// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ save: vi.fn(), invalidate: vi.fn() }));
vi.mock("react-router", () => ({
  useLocation: () => ({ state: null }),
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", role: "member" } }) }));
vi.mock("../src/hooks/useAiServiceStatus", () => ({ useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false }) }));
vi.mock("../src/providers/trpc", () => ({ trpc: {
  useUtils: () => ({ customer: { list: { invalidate: api.invalidate } } }),
  customerGroup: { directory: { useQuery: () => ({ data: [{ id: 42, name: "虚构已有企业", industry: "制造业", visits: [{}] }], isLoading: false, error: null }) } },
  customer: { createFromPack: { useMutation: () => ({ mutateAsync: api.save, isPending: false }) } },
} }));

import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

const key = "fde_generate_state:1";
const pack = {
  customer_summary: "初始摘要", customer_profile: { name: "虚构客户", regions: ["区域甲"] },
  risks: [{ risk: "待核对", level: "high", evidence: { quote: "原始证据" } }],
  faq: [{ question: "问题", answer: "回答", risk: "low", needs_internal_confirmation: true }],
  unknown: { count: 2, empty: null },
};
let host: HTMLDivElement, root: Root;
async function mount() {
  root = createRoot(host);
  await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));
}
async function refresh() {
  await act(async () => root.unmount());
  await mount();
}
function labelled(label: string) {
  const found = host.querySelector(`[aria-label="${label}"]`);
  if (!found) throw Error(`Missing control: ${label}`);
  return found as HTMLInputElement | HTMLTextAreaElement;
}
function button(text: string) {
  const found = Array.from(host.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  if (!found) throw Error(`Missing button: ${text}`);
  return found;
}
function modeButton(text: "上传转写文字" | "上传录音文件") {
  const found = Array.from(host.querySelectorAll("button")).filter(item => item.textContent?.trim().startsWith(text));
  if (found.length !== 1) throw Error(`Missing or ambiguous input mode: ${text}`);
  return found[0];
}
async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}
async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  api.save.mockResolvedValue({ analysisTaskId: null });
  localStorage.clear();
  localStorage.setItem(key, JSON.stringify({ step: "review", mode: "text", customerName: "虚构客户", customerIndustry: "制造业", visitNumber: 1,
    textInput: "虚构拜访原文", parsedJson: pack, rawResponse: JSON.stringify(pack) }));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.appendChild(host);
  await mount();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await act(async () => root.unmount()); host.remove(); localStorage.clear();
});

describe("#56 classified knowledge pack review", () => {
  it.each([null, 42])("R1 preserves customer/visit metadata and durable drafts across actual switches (group=%s)", async customerGroupId => {
    const metadata = { customerGroupId, customerName: customerGroupId ? "虚构已有企业" : "虚构新企业", customerIndustry: "制造业",
      visitNumber: 3, visitAt: "2025-04-03T10:20", visitPurpose: "核对业务需求", participants: "虚构甲、虚构乙" };
    localStorage.setItem(key, JSON.stringify({ ...metadata, step: "upload", mode: "audio", textInput: "旧材料",
      parsedJson: pack, rawResponse: "旧结果", materialSubmissionId: "旧资料提交", textFileName: "旧材料.txt" }));
    await refresh();
    await click(modeButton("上传转写文字"));
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ ...metadata, mode: "text", step: "upload",
      textInput: "", parsedJson: null, rawResponse: "", materialSubmissionId: null, textFileName: null });
    await fill(labelled("拜访原文"), "新材料必须保留");
    const draft = localStorage.getItem(key);
    await click(modeButton("上传转写文字"));
    expect(localStorage.getItem(key)).toBe(draft);
    expect(labelled("拜访原文").value).toBe("新材料必须保留");
    await refresh();
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ ...metadata, mode: "text", textInput: "新材料必须保留" });
    expect((host.querySelector('input[type="datetime-local"]') as HTMLInputElement).value).toBe(metadata.visitAt);
    expect((host.querySelector('input[placeholder*="技术交流"]') as HTMLInputElement).value).toBe(metadata.visitPurpose);
    expect((host.querySelector('input[placeholder*="客户CTO"]') as HTMLInputElement).value).toBe(metadata.participants);
    expect((host.querySelectorAll("select")[0] as HTMLSelectElement).value).toBe(customerGroupId === null ? "__new__" : "42");
    expect((host.querySelectorAll("select")[1] as HTMLSelectElement).value).toBe("制造业");
    expect((host.querySelectorAll("select")[2] as HTMLSelectElement).value).toBe("3");
    await click(modeButton("上传录音文件"));
    await refresh();
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ ...metadata, mode: "audio", textInput: "" });
    await click(modeButton("上传转写文字"));
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ ...metadata, mode: "text", textInput: "" });
  });

  it("restores edits after refresh and saves edited data with unknown fields and sources intact", async () => {
    await fill(labelled("客户摘要"), "人工核对摘要");
    await click(button("客户画像与联系人"));
    await fill(labelled("客户画像 / 名称"), "人工核对名称");
    await refresh();
    expect(labelled("客户摘要").value).toBe("人工核对摘要");
    await click(button("客户画像与联系人"));
    expect(labelled("客户画像 / 名称").value).toBe("人工核对名称");
    expect(host.querySelector('[aria-label*="来源依据"]')).toBeNull();
    await click(button("保存到客户知识库"));
    expect(api.save).toHaveBeenCalledOnce();
    expect(api.save.mock.calls[0][0]).toMatchObject({ summary: "人工核对摘要", data: {
      ...pack, customer_summary: "人工核对摘要", customer_profile: { name: "人工核对名称", regions: ["区域甲"] },
    } });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("keeps edits on a failed save and prevents a same-tick duplicate write while retrying", async () => {
    api.save.mockRejectedValueOnce(Error("临时保存失败"));
    await fill(labelled("客户摘要"), "失败后仍保留");
    await click(button("保存到客户知识库"));
    expect(host.textContent).toContain("临时保存失败");
    expect(JSON.parse(localStorage.getItem(key)!).parsedJson.customer_summary).toBe("失败后仍保留");
    let resolve!: (result: { analysisTaskId: null }) => void;
    api.save.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const save = button("保存到客户知识库");
    await act(async () => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(api.save.mock.calls[1][0].data.customer_summary).toBe("失败后仍保留");
    await act(async () => resolve({ analysisTaskId: null }));
    expect(host.textContent).toContain("客户知识包已保存");
    expect(host.textContent).not.toContain("临时保存失败");
  });

  it("persists an invalid numeric draft across refresh and keeps numbers numeric when corrected", async () => {
    await click(button("其他资料"));
    await fill(labelled("unknown / count"), "");
    expect(button("保存到客户知识库").disabled).toBe(true);
    await refresh();
    await click(button("其他资料"));
    expect(labelled("unknown / count").value).toBe("");
    expect(button("保存到客户知识库").disabled).toBe(true);
    await fill(labelled("unknown / count"), "3.5");
    await click(button("保存到客户知识库"));
    expect(api.save.mock.calls[0][0].data.unknown).toEqual({ count: 3.5, empty: null });
  });

  it("warns when draft storage fails without discarding the current edits", async () => {
    const storage = localStorage;
    const write = vi.fn(() => { throw new DOMException("quota", "QuotaExceededError"); });
    // happy-dom binds Storage instance methods; replacing the actual dependency also proves the failure was injected.
    vi.stubGlobal("localStorage", { getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage), setItem: write });
    await fill(labelled("客户摘要"), "仍在本页");
    expect(write).toHaveBeenCalled();
    expect(host.textContent).toContain("浏览器无法保存当前修改草稿");
    expect(labelled("客户摘要").value).toBe("仍在本页");
    await click(button("保存到客户知识库"));
    expect(api.save.mock.calls[0][0].data.customer_summary).toBe("仍在本页");
  });

  it("does not offer a successful save for an array or empty model result", async () => {
    for (const parsedJson of [[], {}]) {
      localStorage.setItem(key, JSON.stringify({ step: "review", mode: "text", customerName: "虚构客户", parsedJson }));
      await refresh();
      expect(button("保存到客户知识库").disabled).toBe(true);
    }
    expect(api.save).not.toHaveBeenCalled();
  });
});
