// @vitest-environment happy-dom
/**
 * #70 知识包生成按钮在音频模式初始页也可见；两种模式 CTA 统一纯色品牌红，禁用态高对比并说明原因。
 * 只验证组件渲染与点击路径，不调用真实 ASR/模型。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";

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

async function uploadAudio(file: File) {
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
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

describe("#70 知识包生成按钮可见性与样式", () => {
  it("音频模式初始页即渲染生成按钮，禁用并说明需先完成转写", async () => {
    await render();

    const cta = buttonStartsWith("使用 AI 生成客户知识包");
    expect(cta.disabled).toBe(true);
    expect(cta.className).toContain("bg-[#ed1c24]");
    expect(cta.className).toContain("text-white");
    expect(cta.className).not.toContain("bg-gradient");
    expect(cta.className).toContain("disabled:bg-zinc-100");
    expect(cta.className).toContain("disabled:text-zinc-500");
    expect(cta.className).toContain("disabled:opacity-100");
    expect(host.querySelector('[data-testid="process-cta-reason"]')?.textContent).toContain("请先上传录音并完成语音转写");
  });

  it("文字模式 CTA 使用同一套纯色品牌红与高对比禁用态", async () => {
    await render();
    await click(buttonStartsWith("上传转写文字"));

    const cta = buttonStartsWith("使用 AI 生成客户知识包");
    expect(cta.disabled).toBe(true);
    expect(cta.className).toContain("bg-[#ed1c24]");
    expect(cta.className).toContain("hover:bg-[#d00018]");
    expect(cta.className).not.toContain("bg-gradient");
    expect(cta.className).toContain("disabled:bg-zinc-100");
    expect(host.querySelector('[data-testid="process-cta-reason"]')?.textContent).toContain("请先粘贴或上传转写文字");
  });

  it("转写完成且客户信息齐全后音频模式按钮可用，并保留已有转写", async () => {
    await render();
    await fill(host.querySelector('input[placeholder*="输入新客户名称"]') as HTMLInputElement, "测试客户");
    await choose(selectWithOption("请选择客户行业"), "制造业");
    await uploadAudio(new File(["audio"], "meeting.wav", { type: "audio/wav" }));
    await click(buttonStartsWith("开始语音转写"));

    await vi.waitFor(() => expect(host.textContent).toContain("转写完成"));
    expect(host.textContent).toContain("测试转写");
    const cta = buttonStartsWith("使用 AI 生成客户知识包");
    expect(cta.disabled).toBe(false);
    expect(host.querySelector('[data-testid="process-cta-reason"]')).toBeNull();

    await click(cta);
    await vi.waitFor(() => expect(api.processTranscript).toHaveBeenCalledTimes(1));
    expect(api.processTranscript.mock.calls[0][0]).toBe("测试转写");
  });
});
