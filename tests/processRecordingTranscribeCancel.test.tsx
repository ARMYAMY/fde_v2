// @vitest-environment happy-dom
/**
 * 录音转写取消回归：转写中必须能取消，取消后回到输入态并保留已选文件；
 * 不请求真实模型、不依赖浏览器登录态。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, type RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";
import type { ArchivedDraft } from "../src/features/knowledge-pack/draftArchive";
import { CancelledError, processTranscript, transcribeAudio, type TranscriptionResult } from "../src/lib/senseaudio";
import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";
import { hydrateDraft, listArchivedDrafts, readArchivedDraft, readDraftFile, storeDraftFile } from "../src/features/knowledge-pack/draftArchive";

const route = vi.hoisted(() => ({ key: "initial", search: "" }));
const storedFiles = vi.hoisted(() => new Map<string, { userId: number; file: File }>());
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
  commitDraftFiles: vi.fn(async (_userId: number, state: RecordingDraft, accept: (state: RecordingDraft) => boolean) => accept(state) ? state : null),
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
    processTranscript: vi.fn(async () => '{"customer_summary":"不应在恢复读取期间生成"}'),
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
const storeFileMock = vi.mocked(storeDraftFile);
const readFileMock = vi.mocked(readDraftFile);
const hydrateMock = vi.mocked(hydrateDraft);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(route, { key: "initial", search: "" });
  storedFiles.clear();
  vi.mocked(listArchivedDrafts).mockReset().mockResolvedValue([]);
  vi.mocked(readArchivedDraft).mockReset().mockResolvedValue(null);
  vi.mocked(processTranscript).mockClear();
  storeFileMock.mockReset().mockImplementation(async (userId, file, id = `fixture-file-${storedFiles.size}`) => {
    storedFiles.set(id, { userId, file });
    return id;
  });
  readFileMock.mockReset().mockImplementation(async (userId, id) => {
    const stored = storedFiles.get(id);
    return stored?.userId === userId ? stored.file : null;
  });
  hydrateMock.mockReset().mockImplementation(async (userId, state) => {
    const file = state.file ?? (state.audioStorageId ? await readDraftFile(userId, state.audioStorageId) : null);
    if (state.audioStorageId && !file) throw Error("草稿音频暂时无法读取，请重新选择原件。");
    return { ...state, file };
  });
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
  vi.unstubAllGlobals();
  localStorage.clear();
  transcribeMock.mockClear();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function renderRecording() {
  await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));
}

async function refreshRecording() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderRecording();
}

async function chooseAudio(file: File) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

async function removeAudio() {
  const button = container.querySelector<HTMLButtonElement>('[aria-label="移除音频"]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
}

function savedDraft(): RecordingDraft {
  return JSON.parse(localStorage.getItem("fde_generate_state:1")!);
}

async function clickByText(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(candidate =>
    candidate.textContent?.includes(text)
  );
  expect(button, `button containing ${text}`).toBeDefined();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe('归档读取与页面请求互斥', () => {
  it.each(['audio', 'text'] as const)('blocks %s requests during archive reading before restoring another customer', async mode => {
    const boot = savedDraft();
    localStorage.setItem('fde_generate_state:1', JSON.stringify({ ...boot, mode, textInput: mode === 'text' ? '甲的现稿正文' : '' }));
    await renderRecording();
    if (mode === 'audio') await chooseAudio(new File(['original-audio'], '客户甲.wav', { type: 'audio/wav' }));
    const selected: ArchivedDraft = { id: 'archive-b', userId: 1, savedAt: 1,
      state: { ...initialState, mode: 'text', customerGroupId: 2, customerName: '客户乙', customerIndustry: '制造业', textInput: '乙的归档正文' },
    };
    vi.mocked(listArchivedDrafts).mockResolvedValue([selected]);
    const read = deferred<ArchivedDraft | null>();
    vi.mocked(readArchivedDraft).mockReturnValueOnce(read.promise);
    await clickByText('已归档草稿');
    await clickByText('恢复草稿');
    const fields = container.querySelector<HTMLFieldSetElement>('fieldset[aria-label="拜访资料录入"]')!;
    expect(fields.disabled).toBe(true);
    // 用事件派发同时核对命令守卫，不能只依赖 fieldset 的禁用样式。
    await clickByText(mode === 'audio' ? '开始语音转写' : '使用 AI 生成客户知识包');
    expect(transcribeMock).not.toHaveBeenCalled();
    expect(processTranscript).not.toHaveBeenCalled();
    await act(async () => read.resolve(selected));
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === '归档并恢复');
    expect(confirm).toBeDefined();
    await act(async () => confirm!.click());
    expect(fields.disabled).toBe(false);
    expect(savedDraft()).toMatchObject({ customerGroupId: 2, customerName: '客户乙', textInput: '乙的归档正文' });
    expect(transcribeMock).not.toHaveBeenCalled();
    expect(processTranscript).not.toHaveBeenCalled();
  });
});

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

describe("音频选件持久化与移除", () => {
  it.each(["before", "after"])("同客户重新进入时保留音频，初始恢复在上下文替换%s完成", async order => {
    const file = new File(["original-audio"], "保留音频.wav", { type: "audio/wav" });
    storedFiles.set("saved-audio", { userId: 1, file });
    localStorage.setItem("fde_generate_state:1", JSON.stringify({
      customerGroupId: 2, customerName: "客户乙", customerIndustry: "制造业", mode: "audio", step: "upload",
      file: null, audioStorageId: "saved-audio", audioFileInfo: { name: file.name, size: file.size, lastModified: file.lastModified },
      handledContextKey: "previous-entry",
    }));
    Object.assign(route, { key: "same-customer-entry", search: "?newVisitCustomerGroupId=2" });
    const boot = deferred<void>();
    if (order === "after") {
      hydrateMock.mockImplementationOnce(async (_userId, state) => {
        await boot.promise;
        return { ...state, file };
      });
    }
    await renderRecording();
    expect(container.textContent).toContain(file.name);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="移除音频"]')?.disabled).toBe(false);
    expect(container.textContent).toContain("开始语音转写");
    if (order === "after") await act(async () => boot.resolve());
    expect(container.textContent).toContain(file.name);
    await clickByText("开始语音转写");
    expect(transcribeMock.mock.calls[0]?.[0]).toBe(file);
    expect(savedDraft()).toMatchObject({ customerGroupId: 2, audioFileInfo: { name: file.name } });
    await clickByText("取消转写");
  });

  it("同客户重新进入时保留未持久保存音频的重选提示", async () => {
    localStorage.setItem("fde_generate_state:1", JSON.stringify({
      customerGroupId: 2, customerName: "客户乙", mode: "audio", step: "upload", file: null,
      audioStorageId: null, audioFileInfo: { name: "需重选音频.wav", size: 12, lastModified: 100 },
      handledContextKey: "previous-entry",
    }));
    Object.assign(route, { key: "same-customer-entry", search: "?newVisitCustomerGroupId=2" });
    await renderRecording();
    expect(container.textContent).toContain("需重选音频.wav");
    expect(container.textContent).toContain("请重新选择原音频");
    expect(container.textContent).not.toContain("开始语音转写");
    expect(savedDraft().audioFileInfo?.name).toBe("需重选音频.wav");
  });

  it("新音频持久化失败后直接刷新保留新选件元信息，旧音频不能复活", async () => {
    await renderRecording();
    const first = new File(["first-audio"], "旧选择A.wav", { type: "audio/wav", lastModified: 100 });
    const second = new File(["second-audio"], "新选择B.wav", { type: "audio/wav", lastModified: 200 });
    await chooseAudio(first);
    const firstId = savedDraft().audioStorageId;
    expect(firstId).toEqual(expect.any(String));
    const storage = deferred<string>();
    storeFileMock.mockReturnValueOnce(storage.promise);
    await chooseAudio(second);
    const secondId = storeFileMock.mock.calls[1][2];
    expect(secondId).toEqual(expect.any(String));
    expect(secondId).not.toBe(firstId);
    expect(savedDraft()).toMatchObject({
      audioStorageId: secondId,
      audioFileInfo: { name: second.name, size: second.size, lastModified: 200 },
    });
    await act(async () => storage.reject(new DOMException("Full", "QuotaExceededError")));
    expect(container.textContent).toContain(second.name);
    expect(savedDraft()).toMatchObject({
      audioStorageId: null,
      audioFileInfo: { name: second.name, size: second.size, lastModified: 200 },
    });

    // 不编辑其他字段，立即卸载并重新挂载，读取刚才落盘的草稿。
    await refreshRecording();
    expect(container.textContent).not.toContain(first.name);
    expect(container.textContent).toContain(second.name);
    expect(container.textContent).toMatch(/重新选择|重选/);
    expect(container.textContent).not.toContain("开始语音转写");
    expect(savedDraft().audioStorageId).toBeNull();
    expect(savedDraft().audioFileInfo?.name).toBe(second.name);
  });

  it("新选件元信息无法落盘时维持原音频选择并明确反馈", async () => {
    await renderRecording();
    const first = new File(["first-audio"], "已保存A.wav", { type: "audio/wav" });
    await chooseAudio(first);
    const original = savedDraft();
    const storage = localStorage;
    const write = vi.fn(() => { throw new DOMException("Full", "QuotaExceededError"); });
    vi.stubGlobal("localStorage", {
      getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage), setItem: write,
    });
    await chooseAudio(new File(["second-audio"], "不能接管B.wav", { type: "audio/wav" }));
    expect(write).toHaveBeenCalledOnce();
    expect(storeFileMock).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(first.name);
    expect(container.textContent).not.toContain("不能接管B.wav");
    expect(container.textContent).toMatch(/浏览器.*(?:存储|保存)/);
    expect(savedDraft()).toMatchObject({ audioStorageId: original.audioStorageId, audioFileInfo: original.audioFileInfo });
  });

  it("移除已保存音频后直接刷新不会恢复该音频", async () => {
    await renderRecording();
    const file = new File(["saved-audio"], "移除A.wav", { type: "audio/wav" });
    await chooseAudio(file);
    expect(savedDraft().audioStorageId).toEqual(expect.any(String));
    await removeAudio();
    expect(savedDraft()).toMatchObject({ file: null, audioStorageId: null, audioFileInfo: null });
    expect(container.textContent).not.toContain(file.name);
    await refreshRecording();
    expect(container.textContent).not.toContain(file.name);
    expect(container.textContent).not.toContain("开始语音转写");
    expect(savedDraft()).toMatchObject({ audioStorageId: null, audioFileInfo: null });
  });

  it("音频保存未完成时移除，迟到成功不能重新选择该音频", async () => {
    await renderRecording();
    const first = new File(["first-audio"], "此前A.wav", { type: "audio/wav" });
    const second = new File(["pending-audio"], "已移除B.wav", { type: "audio/wav" });
    await chooseAudio(first);
    const storage = deferred<string>();
    storeFileMock.mockReturnValueOnce(storage.promise);
    await chooseAudio(second);
    const pendingId = storeFileMock.mock.calls[1][2]!;
    expect(container.textContent).toContain(second.name);
    await removeAudio();
    expect(savedDraft()).toMatchObject({ audioStorageId: null, audioFileInfo: null });
    // 模拟数据库随后完成写入，页面仍必须遵守已执行的移除决定。
    storedFiles.set(pendingId, { userId: 1, file: second });
    await act(async () => storage.resolve(pendingId));
    expect(container.textContent).not.toContain(first.name);
    expect(container.textContent).not.toContain(second.name);
    expect(container.textContent).not.toContain("开始语音转写");
    expect(savedDraft()).toMatchObject({ file: null, audioStorageId: null, audioFileInfo: null });
    await refreshRecording();
    expect(container.textContent).not.toContain(second.name);
    expect(savedDraft().audioStorageId).toBeNull();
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
