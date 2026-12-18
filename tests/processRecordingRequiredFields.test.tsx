// @vitest-environment happy-dom
/**
 * #92 客户行业必填校验前移到生成前：模型请求发出前拦截，补选行业后可直接生成。
 * 全程只挂组件与替身，不调用真实转写/模型服务。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  processTranscript: vi.fn(async (_transcript: string, _meta: Record<string, unknown>) => '{"customer_summary":"测试摘要"}'),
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

async function switchToTextMode() {
  await click(buttonStartsWith("上传转写文字"));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("#92 客户行业必填校验前移", () => {
  it("正文与客户名称齐全但行业为空时，生成按钮禁用且不会发起模型请求", async () => {
    await render();
    await switchToTextMode();

    await fill(host.querySelector("textarea")!, "客户介绍了生产线质检和知识库需求。");
    await fill(host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement, "测试客户");

    const cta = buttonStartsWith("使用 AI 生成客户知识包");
    expect(cta.disabled).toBe(true);

    // 即使事件被直接派发到按钮上，也必须在校验处返回，不能创建 AbortController 后发请求。
    await click(cta);
    expect(api.processTranscript).not.toHaveBeenCalled();
    expect(host.textContent).toContain("请选择客户行业");
  });

  it("补选行业后保留已输入正文与客户名称，可继续生成并带上行业", async () => {
    await render();
    await switchToTextMode();

    const textarea = host.querySelector("textarea")!;
    await fill(textarea, "客户介绍了生产线质检和知识库需求。");
    await fill(host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement, "测试客户");
    await choose(selectWithOption("请选择客户行业"), "制造业");

    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("客户介绍了生产线质检和知识库需求。");
    expect((host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement).value).toBe("测试客户");

    const cta = buttonStartsWith("使用 AI 生成客户知识包");
    expect(cta.disabled).toBe(false);
    await click(cta);

    await vi.waitFor(() => expect(api.processTranscript).toHaveBeenCalledTimes(1));
    const [transcript, metadata] = api.processTranscript.mock.calls[0];
    expect(transcript).toBe("客户介绍了生产线质检和知识库需求。");
    expect(metadata.customerName).toBe("测试客户");
    expect(metadata.customerIndustry).toBe("制造业");
  });
});
