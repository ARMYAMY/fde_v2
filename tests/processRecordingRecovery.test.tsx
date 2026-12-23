// @vitest-environment happy-dom
/**
 * #94 转写/生成中刷新后不再卡在无请求的忙状态；恢复时归一化到输入页并提示，转写可取消。
 * 只使用组件替身与假音频文件，不调用真实 ASR/模型。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";

const api = vi.hoisted(() => ({
  processTranscript: vi.fn(),
  transcribeAudio: vi.fn(),
  createFromPack: vi.fn(async () => ({ analysisTaskId: null })),
  invalidate: vi.fn(),
}));

vi.mock("react-router", () => ({
  useLocation: () => ({ state: null }),
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn(async () => ({ value: "" })) } }));
vi.mock("../src/features/knowledge-pack/draftArchive", () => ({
  storeDraftFile: vi.fn(async (_userId: number, _file: File, id?: string) => id ?? "fixture-file"),
  readDraftFile: vi.fn(async () => null),
  commitDraftFiles: vi.fn(async (_userId: number, state: RecordingDraft, accept: (state: RecordingDraft) => boolean) => accept(state) ? state : null),
  hydrateDraft: vi.fn(async (_userId: number, state: RecordingDraft) => state),
  archiveDraft: vi.fn(async () => undefined),
  listArchivedDrafts: vi.fn(async () => []),
  readArchivedDraft: vi.fn(async () => null),
}));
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

import { CancelledError } from "../src/lib/senseaudio";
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

async function uploadAudio(file: File) {
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

function seedDraft(partial: Record<string, unknown>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(partial));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.transcribeAudio.mockImplementation(async () => ({
    text: "测试转写", duration: 1000, audio_info: { duration: 1000, format: "wav" },
  }));
  api.processTranscript.mockImplementation(async () => '{"customer_summary":"测试摘要"}');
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

describe("#94 忙状态刷新恢复", () => {
  it("转写中刷新恢复到输入页并提示重新选音频，保留客户信息且不自动重发转写", async () => {
    seedDraft({
      step: "transcribing", mode: "audio", file: null, transcript: null, textInput: "",
      rawResponse: "", parsedJson: null, error: "",
      customerName: "测试客户", customerIndustry: "制造业", visitNumber: 2,
      visitPurpose: "技术交流", participants: "客户CTO", customerGroupId: null, visitAt: "2026-11-20T10:00",
    });

    await render();

    expect(host.textContent).not.toContain("正在语音转写");
    expect(host.textContent).toContain("上次的语音转写在页面刷新时被中断");
    expect(host.textContent).toContain("重新选择音频文件");
    expect(host.textContent).toContain("点击或拖拽上传音频文件");
    expect(api.transcribeAudio).not.toHaveBeenCalled();
    expect(api.processTranscript).not.toHaveBeenCalled();

    expect((host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement).value).toBe("测试客户");
    expect(selectWithOption("制造业").value).toBe("制造业");
    expect(selectWithOption("第 2 次拜访").value).toBe("2");

    // 草稿中的忙状态已归一化，第二次刷新不会继续卡在转写中。
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).step).toBe("upload");
  });

  it("AI 生成中刷新恢复到输入页并提示不会自动重发，已取得的转写文字保留", async () => {
    seedDraft({
      step: "processing", mode: "audio", file: null,
      transcript: { text: "已取得的转写内容" }, textInput: "已取得的转写内容",
      rawResponse: "", parsedJson: null, error: "",
      customerName: "测试客户", customerIndustry: "制造业", visitNumber: 1,
      visitPurpose: "", participants: "", customerGroupId: null, visitAt: "",
    });

    await render();

    expect(host.textContent).not.toContain("AI 正在处理内容");
    expect(host.textContent).toContain("上次的 AI 生成在页面刷新时被中断");
    expect(host.textContent).toContain("不会自动重新发起模型请求");
    expect(host.textContent).toContain("已取得的转写内容");
    expect(host.textContent).toContain("转写完成");
    expect(api.processTranscript).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).step).toBe("upload");
  });

  it("转写可取消：取消后回到输入页并提示，不再等待失去关联的请求", async () => {
    api.transcribeAudio.mockImplementation((_file: File, options: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new CancelledError()));
      }));

    await render();
    await fill(host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement, "测试客户");
    await uploadAudio(new File(["audio"], "meeting.wav", { type: "audio/wav" }));
    await click(buttonStartsWith("开始语音转写"));

    await vi.waitFor(() => expect(buttonStartsWith("取消转写")).toBeTruthy());
    const call = api.transcribeAudio.mock.calls[0] as [File, { signal?: AbortSignal }];
    expect(call[0]).toBeInstanceOf(File);
    expect(call[1].signal).toBeInstanceOf(AbortSignal);

    await click(buttonStartsWith("取消转写"));
    await vi.waitFor(() => expect(host.textContent).toContain("已取消转写"));
    expect(host.textContent).not.toContain("正在语音转写");
    expect(host.textContent).toContain("点击或拖拽上传音频文件");
    expect(api.transcribeAudio).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).step).toBe("upload");
  });
});
