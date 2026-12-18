// @vitest-environment happy-dom
/**
 * 录音转写取消回归：转写中必须能取消，取消后回到输入态并保留已选文件；
 * 不请求真实模型、不依赖浏览器登录态。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";
import { CancelledError, transcribeAudio, type TranscriptionResult } from "../src/lib/senseaudio";
import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

const route = vi.hoisted(() => ({ key: "initial", search: "" }));
vi.mock("react-router", () => ({ Link: () => null, useLocation: () => ({ state: null, ...route }) }));
vi.mock("mammoth", () => ({
  default: { extractRawText: vi.fn(async () => ({ value: "" })) },
}));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({
      customer: { list: { invalidate: vi.fn() } },
      client: { customerGroup: {
        getMaster: { query: vi.fn(async ({ groupId }: { groupId: number }) => ({ id: groupId })) },
        directory: { query: vi.fn(async () => [{ id: 2, name: "客户乙", industry: "制造业" }]) },
      } },
    }),
    customerGroup: { directory: { useQuery: () => ({ data: [] }) } },
    customer: {
      createFromPack: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));
vi.mock("../src/features/knowledge-pack/draftArchive", () => ({
  storeDraftFile: vi.fn(async (_userId: number, _file: File, id?: string) => id ?? "fixture-file"),
  readDraftFile: vi.fn(async () => null),
  hydrateDraft: vi.fn(async (_userId: number, state: RecordingDraft) => state),
  archiveDraft: vi.fn(async () => undefined),
  listArchivedDrafts: vi.fn(async () => []),
  readArchivedDraft: vi.fn(async () => null),
}));
vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, name: "fixture" } }),
}));
vi.mock("../src/hooks/useAiServiceStatus", () => ({
  useAiServiceStatus: () => ({
    available: true,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../src/lib/senseaudio", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/senseaudio")>(
    "../src/lib/senseaudio"
  );
  return {
    ...actual,
    transcribeAudio: vi.fn(
      (_file: File, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () =>
            reject(new actual.CancelledError())
          );
        })
    ),
  };
});

const transcribeMock = vi.mocked(transcribeAudio);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(route, { key: "initial", search: "" });
  localStorage.clear();
  localStorage.setItem(
    "fde_generate_state:1",
    JSON.stringify({
      step: "upload",
      mode: "audio",
      customerName: "合成客户",
      customerIndustry: "制造业",
      visitNumber: 1,
    })
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  transcribeMock.mockClear();
});

async function clickByText(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(candidate =>
    candidate.textContent?.includes(text)
  );
  expect(button, `button containing ${text}`).toBeDefined();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("知识包生成页的转写取消", () => {
  it("取消转写后回到输入态并保留录音文件", async () => {
    await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));

    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File([new Uint8Array(64)], "meeting.wav", {
      type: "audio/wav",
    });
    Object.defineProperty(input!, "files", {
      configurable: true,
      value: [file],
    });
    await act(async () => {
      input!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("meeting.wav");
    expect(container.textContent).toContain("开始语音转写");

    await clickByText("开始语音转写");
    expect(container.textContent).toContain("正在语音转写");
    expect(container.textContent).toContain("取消转写");
    const signal = transcribeMock.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    await clickByText("取消转写");
    expect(signal!.aborted).toBe(true);
    // 让 mock Promise 的取消分支完成，再断言页面已回到输入态。
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain(
      "已取消转写：录音文件仍保留，可重新开始。"
    );
    expect(container.textContent).toContain("meeting.wav");
    expect(container.textContent).toContain("开始语音转写");
  });

  it.each(["success", "cancel"])("客户上下文切换后旧转写的 %s 结果不能改写新草稿", async outcome => {
    let resolve!: (result: TranscriptionResult) => void;
    let reject!: (error: Error) => void;
    transcribeMock.mockReturnValueOnce(new Promise<TranscriptionResult>((done, fail) => {
      resolve = done; reject = fail;
    }));
    await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["audio"], "客户甲.wav", { type: "audio/wav" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await clickByText("开始语音转写");
    const signal = transcribeMock.mock.calls[0][1]?.signal;
    expect(container.textContent).toContain("正在语音转写");

    // The new route reopens the account's active customer B draft while A's response remains pending.
    localStorage.setItem("fde_generate_state:1", JSON.stringify({
      customerGroupId: 2, customerName: "客户乙", customerIndustry: "制造业",
      mode: "text", step: "upload", textInput: "客户乙的待处理正文",
    }));
    Object.assign(route, { key: "customer-b", search: "?newVisitCustomerGroupId=2" });
    await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));
    expect(signal?.aborted).toBe(true);
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="拜访原文"]')?.value).toBe("客户乙的待处理正文");

    await act(async () => {
      if (outcome === "success") resolve({ text: "客户甲的迟到转写", duration: 1, audio_info: { duration: 1, format: "wav" } });
      else reject(new CancelledError());
    });
    expect(JSON.parse(localStorage.getItem("fde_generate_state:1")!)).toMatchObject({
      customerGroupId: 2, customerName: "客户乙", textInput: "客户乙的待处理正文", step: "upload",
    });
    expect(container.textContent).not.toContain("客户甲的迟到转写");
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="拜访原文"]')?.value).toBe("客户乙的待处理正文");
  });
});

describe("知识包生成页的拜访时间上限", () => {
  it("用本地时间给 datetime-local 设置 max=现在+5 分钟，避免误填未来日期", async () => {
    await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));

    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    );
    expect(input).not.toBeNull();
    const max = input!.getAttribute("max");
    expect(max).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    // datetime-local 的 max 必须是本地墙上时间（不是 UTC ISO 串），
    // 解析后应落在“现在 + 5 分钟时钟容差”附近。
    const parsedMax = new Date(max!).getTime();
    const deltaMs = parsedMax - Date.now();
    expect(Number.isNaN(parsedMax)).toBe(false);
    expect(deltaMs).toBeGreaterThan(3 * 60_000);
    expect(deltaMs).toBeLessThanOrEqual(5 * 60_000 + 60_000);
  });
});
