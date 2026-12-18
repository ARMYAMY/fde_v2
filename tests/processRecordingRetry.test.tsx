// @vitest-environment happy-dom
/**
 * #53 审核页“重新处理”保留客户信息与材料，回到输入页可直接重新生成。
 * 模型响应用替身返回不可解析文本，不调用真实模型。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  processTranscript: vi.fn(),
  transcribeAudio: vi.fn(async () => ({ text: "测试转写", duration: 1000, audio_info: { duration: 1000, format: "wav" } })),
  createFromPack: vi.fn(async () => ({ analysisTaskId: null })),
  invalidate: vi.fn(),
}));

vi.mock("react-router", () => ({
  useLocation: () => ({ state: null }),
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn(async () => ({ value: "" })) } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", role: "member" } }) }));
vi.mock("../src/hooks/useAiServiceStatus", () => ({
  useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../src/lib/senseaudio", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/lib/senseaudio")>();
  return { ...actual, transcribeAudio: api.transcribeAudio, processTranscript: api.processTranscript };
});
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ customer: { list: { invalidate: api.invalidate } } }),
    customerGroup: { directory: { useQuery: () => ({ data: [], isLoading: false, error: null }) } },
    customer: { createFromPack: { useMutation: () => ({ mutateAsync: api.createFromPack, isPending: false }) } },
  },
}));

import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

const STORAGE_KEY = "fde_generate_state:1";

let host: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<AppProviders><ProcessRecording /></AppProviders>);
  });
}

function buttonStartsWith(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).filter(candidate => candidate.textContent?.trim().startsWith(text));
  if (found.length !== 1) throw new Error(`Missing or ambiguous button: ${text} (matched ${found.length})`);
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

function selectWithOption(label: string): HTMLSelectElement {
  const found = Array.from(host.querySelectorAll("select")).find(select =>
    Array.from(select.options).some(option => option.textContent?.trim() === label));
  if (!found) throw new Error(`Missing select option: ${label}`);
  return found;
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const transcriptText = "客户介绍了生产线质检、知识库和售后知识沉淀需求。";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.processTranscript.mockImplementation(async () => "模型返回了无法解析的文本，没有 JSON");
  api.createFromPack.mockImplementation(async () => ({ analysisTaskId: null }));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("#53 解析失败后重新处理", () => {
  it("重新处理保留材料与客户信息，回到输入页并可直接再次生成", async () => {
    await render();
    await click(buttonStartsWith("上传转写文字"));
    await fill(host.querySelector("textarea")!, transcriptText);
    await fill(host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement, "测试客户");
    await choose(selectWithOption("请选择客户行业"), "制造业");
    await fill(host.querySelector('input[placeholder*="技术交流"]') as HTMLInputElement, "技术交流");
    await click(buttonStartsWith("使用 AI 生成客户知识包"));

    await vi.waitFor(() => expect(host.textContent).toContain("无法自动解析为 JSON"));
    expect(api.processTranscript).toHaveBeenCalledTimes(1);

    await click(buttonStartsWith("重新处理"));
    await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());

    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe(transcriptText);
    expect((host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement).value).toBe("测试客户");
    expect(selectWithOption("制造业").value).toBe("制造业");
    expect((host.querySelector('input[placeholder*="技术交流"]') as HTMLInputElement).value).toBe("技术交流");
    expect(host.textContent).toContain("已保留客户信息与材料");
    expect(host.textContent).toContain("使用 AI 生成客户知识包");

    // 没有旧的解析错误与模型原文；用户可直接重新生成。
    expect(host.textContent).not.toContain("无法自动解析为 JSON");
    expect(host.textContent).not.toContain("模型返回了无法解析的文本");
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).step).toBe("upload");

    await click(buttonStartsWith("使用 AI 生成客户知识包"));
    await vi.waitFor(() => expect(api.processTranscript).toHaveBeenCalledTimes(2));
    expect(api.processTranscript.mock.calls[1][0]).toBe(transcriptText);
    expect(api.processTranscript.mock.calls[1][1].customerIndustry).toBe("制造业");
  });
});
