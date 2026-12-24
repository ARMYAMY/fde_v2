// @vitest-environment happy-dom
/** #55：正式页面交互；文件读取及模型边界受控，不请求真实模型或数据库。 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeDraftFile } from "../src/features/knowledge-pack/draftArchive";
import type { RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";
import { MAX_VISIT_MATERIAL_LENGTH } from "../contracts/visitMaterials";

const api = vi.hoisted(() => ({
  processTranscript: vi.fn(),
  extractRawText: vi.fn(),
  saveMaterials: vi.fn(),
  invalidate: vi.fn(),
  location: { key: "direct", search: "" },
  master: vi.fn(), directory: vi.fn(), archive: vi.fn(),
}));
vi.mock("react-router", () => ({
  useLocation: () => ({ state: null, ...api.location }),
  Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: api.extractRawText } }));
vi.mock("../src/features/knowledge-pack/draftArchive", () => {
  const files = new Map<string, { userId: number; file: File }>();
  return {
    storeDraftFile: vi.fn(async (userId: number, file: File, requestedId?: string) => {
      const id = requestedId ?? `fixture-file-${files.size + 1}`;
      files.set(id, { userId, file });
      return id;
    }),
    readDraftFile: vi.fn(async (userId: number, id: string) => {
      const saved = files.get(id);
      return saved?.userId === userId ? saved.file : null;
    }),
    commitDraftFiles: vi.fn(async (_userId: number, state: RecordingDraft, accept: (state: RecordingDraft) => boolean) => accept(state) ? state : null),
    hydrateDraft: vi.fn(async (userId: number, state: RecordingDraft) => {
      const read = (id: string) => {
        const saved = files.get(id);
        return saved?.userId === userId ? saved.file : null;
      };
      return { ...state,
        file: state.file ?? (state.audioStorageId ? read(state.audioStorageId) : null),
        textFiles: state.textFiles.map(entry => ({ ...entry,
          originalFile: entry.originalFile ?? (entry.fileStorageId ? read(entry.fileStorageId) ?? undefined : undefined),
        })),
      };
    }),
    archiveDraft: api.archive,
    listArchivedDrafts: vi.fn(async () => []),
    readArchivedDraft: vi.fn(async () => null),
  };
});
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, username: "tester", role: "member" } }) }));
vi.mock("../src/hooks/useAiServiceStatus", () => ({
  useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../src/lib/senseaudio", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/lib/senseaudio")>();
  return { ...actual, processTranscript: api.processTranscript };
});
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        customer: { saveVisitMaterials: { mutate: api.saveMaterials } },
        customerGroup: { getMaster: { query: api.master }, directory: { query: api.directory } },
      },
      customer: { list: { invalidate: api.invalidate }, listByName: { invalidate: api.invalidate } },
      customerGroup: { list: { invalidate: api.invalidate }, getMaster: { invalidate: api.invalidate }, directory: { invalidate: api.invalidate } },
    }),
    customerGroup: {
      list: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
      directory: { useQuery: () => ({ data: [], isLoading: false, error: null }) },
    },
    customer: { createFromPack: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) } },
  },
}));

import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";

const STORAGE_KEY = "fde_generate_state:1";
const draft = { mode: "text", step: "upload", customerName: "虚构多文件客户", customerIndustry: "制造业", visitNumber: 1 };
let host: HTMLDivElement;
let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function bytes(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

function file(name: string, text: string, read?: () => Promise<ArrayBuffer>) {
  const result = new File([text], name);
  Object.defineProperty(result, "arrayBuffer", { value: read ?? (() => Promise.resolve(bytes(text))) });
  return result;
}

async function render(saved: Record<string, unknown> = {}) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...draft, ...saved }));
  await act(async () => { root.render(<AppProviders><ProcessRecording /></AppProviders>); });
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(item => item.textContent?.trim().startsWith(text));
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function textarea(): HTMLTextAreaElement {
  return host.querySelector('textarea[aria-label="拜访原文"]')!;
}

function selectedNames() {
  return Array.from(host.querySelectorAll('ul[aria-label="已选文字文件"] li p:first-child')).map(item => item.textContent);
}

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

async function remove(name: string) {
  const target = host.querySelector(`button[aria-label="移除 ${name}"]`);
  if (!target) throw new Error(`Missing file removal: ${name}`);
  await click(target);
}

async function fill(text: string) {
  await act(async () => {
    const target = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(target, text);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function upload(files: File[]) {
  const input = host.querySelector('input[type="file"][multiple]')!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

async function drop(files: File[]) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files } });
  await act(async () => { textarea().parentElement!.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

async function confirmAction(label: string) {
  const target = Array.from(document.body.querySelectorAll("button")).find(item => item.textContent?.trim() === label);
  expect(target, label).toBeDefined();
  await act(async () => { target!.click(); });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.assign(api.location, { key: "direct", search: "" });
  api.master.mockResolvedValue({ id: 2 });
  api.directory.mockResolvedValue([{ id: 2, name: "虚构客户乙", industry: "制造业" }]);
  api.archive.mockResolvedValue(undefined);
  api.processTranscript.mockResolvedValue('{"customer_summary":"虚构摘要"}');
  api.extractRawText.mockResolvedValue({ value: "虚构 DOCX 正文" });
  api.saveMaterials.mockResolvedValue({ slug: "fictional-visit", customerName: draft.customerName });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe('客户读取失败后的在途文字解析', () => {
  it('waits for the active file read before continuing the same draft without dropping its parsed text', async () => {
    Object.assign(api.location, { key: 'context-failed', search: '?newVisitCustomerGroupId=2' });
    api.master.mockRejectedValueOnce(Error('客户上下文读取失败'));
    await render();
    expect(host.textContent).toContain('客户上下文读取失败');
    const read = deferred<ArrayBuffer>();
    const original = '仍在解析的原始正文';
    await upload([file('待读原件.txt', original, () => read.promise)]);
    const continueDraft = button('继续当前草稿');
    expect(continueDraft.disabled).toBe(true);
    expect(button('重新读取客户').disabled).toBe(true);
    expect(button('已归档草稿').disabled).toBe(true);
    await click(button('重新读取客户'));
    expect(api.master).toHaveBeenCalledOnce();
    await click(continueDraft);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).textFileStatus).toBe('reading');
    await act(async () => read.resolve(bytes(original)));
    expect(textarea().value).toBe(original);
    expect(continueDraft.disabled).toBe(false);
    await click(continueDraft);
    expect(textarea().value).toBe(original);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(saved.textFileStatus).toBeNull();
    expect(saved.textFiles).toMatchObject([{ name: '待读原件.txt', status: 'ready', text: original }]);
    expect(button('使用 AI 生成客户知识包').disabled).toBe(false);
    await click(button('使用 AI 生成客户知识包'));
    expect(api.processTranscript.mock.calls[0][0]).toBe(original);
  });
});

describe("#55 首次生成的多份转写文字", () => {
  it("一次多选 TXT/MD，后续 DOCX 先完成仍按选择顺序提交完整正文", async () => {
    const first = deferred<ArrayBuffer>();
    await render();
    await upload([file("第一份.txt", "甲", () => first.promise), file("第二份.md", "乙")]);
    await upload([file("第三份.docx", "synthetic docx")]);
    expect(selectedNames()).toEqual(["第一份.txt", "第二份.md", "第三份.docx"]);
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    await act(async () => { first.resolve(bytes("甲")); });
    expect(textarea().value).toBe("甲\n\n乙\n\n虚构 DOCX 正文");
    expect(api.extractRawText).toHaveBeenCalledTimes(1);
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript).toHaveBeenCalledWith("甲\n\n乙\n\n虚构 DOCX 正文", expect.objectContaining({ customerName: draft.customerName }));
  });

  it("移除已读取和待读项后，迟到成功不能复活或进入生成正文", async () => {
    const late = deferred<ArrayBuffer>();
    await render();
    await upload([file("保留.txt", "保留正文"), file("错选.md", "移除正文"), file("待读.txt", "", () => late.promise)]);
    await remove("错选.md");
    await remove("待读.txt");
    await act(async () => { late.resolve(bytes("迟到正文")); });
    expect(selectedNames()).toEqual(["保留.txt"]);
    expect(textarea().value).toBe("保留正文");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(false);
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("保留正文");
  });

  it("单份不可读阻止生成，移除失败项后可用文件仍可提交", async () => {
    api.extractRawText.mockRejectedValueOnce(new Error("synthetic parser failure"));
    await render();
    await upload([file("可用.txt", "可用正文"), file("损坏.docx", "broken")]);
    expect(selectedNames()).toEqual(["可用.txt", "损坏.docx"]);
    expect(host.textContent).toContain("文件无法读取");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    await click(button("先保存资料"));
    expect(api.saveMaterials).not.toHaveBeenCalled();
    expect(api.processTranscript).not.toHaveBeenCalled();
    await remove("损坏.docx");
    expect(textarea().value).toBe("可用正文");
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("可用正文");
  });

  it("重新选择替换失败项，同时保留之前成功的文件", async () => {
    await render();
    await upload([file("已有.txt", "已有正文"), file("坏.txt", "", async () => { throw new Error("unreadable"); })]);
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    await upload([file("追加.md", "追加正文")]);
    expect(selectedNames()).toEqual(["已有.txt", "追加.md"]);
    expect(textarea().value).toBe("已有正文\n\n追加正文");
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("已有正文\n\n追加正文");
  });

  it("手改后清空文件清单，迟到失败不得覆盖手工正文或恢复错误", async () => {
    const late = deferred<ArrayBuffer>();
    await render();
    await upload([file("待读.txt", "", () => late.promise)]);
    await fill("人工修正正文");
    await act(async () => { late.reject(new Error("late failure")); });
    expect(selectedNames()).toEqual([]);
    expect(textarea().value).toBe("人工修正正文");
    expect(host.textContent).not.toContain("文件无法读取");
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("人工修正正文");
  });

  it("切换方式后清空材料，旧读取完成不得回写到新的文字输入", async () => {
    const late = deferred<ArrayBuffer>();
    await render();
    await upload([file("旧文件.txt", "", () => late.promise)]);
    await click(button("上传录音文件"));
    await click(button("上传转写文字"));
    await fill("切换后的正文");
    await act(async () => { late.resolve(bytes("旧文件正文")); });
    expect(textarea().value).toBe("切换后的正文");
    expect(selectedNames()).toEqual([]);
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("切换后的正文");
  });

  it("读取目标客户期间的拖放不能写入或改动原草稿", async () => {
    const identity = deferred<{ id: number }>();
    api.master.mockReturnValueOnce(identity.promise);
    Object.assign(api.location, { key: "target-customer", search: "?newVisitCustomerGroupId=2" });
    await render({ customerGroupId: 1, textInput: "原稿正文", textFiles: [
      { id: "original", name: "原稿.txt", size: 12, status: "ready", text: "原稿正文" },
    ] });
    expect(api.master).toHaveBeenCalledWith({ groupId: 2 });
    expect(host.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    const before = localStorage.getItem(STORAGE_KEY);
    await drop([file("等待期间错投.txt", "不能归入原稿")]);
    expect(storeDraftFile).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    expect(selectedNames()).toEqual(["原稿.txt"]);
    expect(textarea().value).toBe("原稿正文");
    await act(async () => identity.resolve({ id: 2 }));
    await confirmAction("继续原草稿");
    expect(api.archive).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ customerGroupId: 1, textInput: "" });
    expect(textarea().value).toBe("原稿正文");
  });

  it("归档等待期间的拖放不能改变已保护的完整材料", async () => {
    await render({ customerGroupId: 1 });
    const original = file("原稿.txt", "原稿正文");
    await upload([original]);
    const protection = deferred<void>();
    api.archive.mockReturnValueOnce(protection.promise);
    Object.assign(api.location, { key: "archive-target", search: "?newVisitCustomerGroupId=2" });
    await act(async () => root.render(<AppProviders><ProcessRecording /></AppProviders>));
    await confirmAction("归档并切换");
    expect(api.archive).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    const before = localStorage.getItem(STORAGE_KEY);
    const storedFiles = vi.mocked(storeDraftFile).mock.calls.length;
    await drop([file("归档期间错投.md", "不能混入待保护材料")]);
    expect(vi.mocked(storeDraftFile).mock.calls).toHaveLength(storedFiles);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    expect(selectedNames()).toEqual(["原稿.txt"]);
    const protectedDraft = api.archive.mock.calls[0][1] as RecordingDraft;
    expect(protectedDraft).toMatchObject({ customerGroupId: 1, textInput: "原稿正文" });
    expect(protectedDraft.textFiles).toHaveLength(1);
    expect(protectedDraft.textFiles[0]).toMatchObject({ name: "原稿.txt", text: "原稿正文" });
    expect(protectedDraft.textFiles[0].originalFile).toBe(original);
    await act(async () => protection.resolve(undefined));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ customerGroupId: 2, textInput: "", textFiles: [] });
  });

  it("手工正文后移除坏文件和待读项仍保留手工正文，迟到结果不复活", async () => {
    const late = deferred<ArrayBuffer>();
    await render();
    await fill("原有手工正文");
    await upload([file("坏.txt", "", async () => { throw new Error("unreadable"); })]);
    await remove("坏.txt");
    expect(textarea().value).toBe("原有手工正文");
    await upload([file("待读.txt", "", () => late.promise)]);
    await remove("待读.txt");
    await act(async () => { late.resolve(bytes("不能出现的正文")); });
    expect(textarea().value).toBe("原有手工正文");
    expect(selectedNames()).toEqual([]);
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("原有手工正文");
  });

  it("兼容旧单文件草稿，保存仍携带原文件名与原正文", async () => {
    await render({ textInput: "旧单文件正文", textFileName: "旧纪要.txt", textFileStatus: null });
    expect(selectedNames()).toEqual(["旧纪要.txt"]);
    expect(textarea().value).toBe("旧单文件正文");
    await click(button("先保存资料"));
    expect(api.saveMaterials).toHaveBeenCalledWith(expect.objectContaining({ content: "旧单文件正文", fileName: "旧纪要.txt" }));
  });

  it("刷新遇到待读项仅提示中断，移除后可用正文继续生成且不自动请求", async () => {
    await render({
      textInput: "已读正文", textFileStatus: "reading", textFiles: [
        { id: "ready", name: "已读.txt", size: 12, status: "ready", text: "已读正文" },
        { id: "pending", name: "中断.txt", size: 12, status: "reading", text: "" },
      ],
    });
    expect(host.textContent).toContain("文件读取中断");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    expect(api.processTranscript).not.toHaveBeenCalled();
    await remove("中断.txt");
    expect(textarea().value).toBe("已读正文");
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("已读正文");
  });

  it("草稿只保存一份文件正文，重新打开恢复清单和联合输入后仍可移除", async () => {
    await render();
    await upload([file("第一份.txt", "首份正文"), file("第二份.md", "次份正文")]);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(saved.textInput).toBe("");
    expect(saved.textFiles.map((item: { text: string }) => item.text)).toEqual(["首份正文", "次份正文"]);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(<AppProviders><ProcessRecording /></AppProviders>); });
    expect(selectedNames()).toEqual(["第一份.txt", "第二份.md"]);
    expect(textarea().value).toBe("首份正文\n\n次份正文");
    expect(api.processTranscript).not.toHaveBeenCalled();
    await remove("第一份.txt");
    await click(button("使用 AI 生成客户知识包"));
    expect(api.processTranscript.mock.calls[0][0]).toBe("次份正文");
  });

  it("超过单文件 5MB 在读取前拒绝，保留可用项且阻止提交", async () => {
    const read = vi.fn(async () => bytes("不应读取"));
    const large = file("超限.txt", "", read);
    Object.defineProperty(large, "size", { value: 5 * 1024 * 1024 + 1 });
    await render();
    await upload([file("保留.md", "有效正文"), large]);
    expect(read).not.toHaveBeenCalled();
    expect(vi.mocked(storeDraftFile).mock.calls.map(([, stored]) => stored.name)).toEqual(["保留.md"]);
    expect(host.textContent).toContain("文件大小超过 5MB");
    expect(textarea().value).toBe("有效正文");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    expect(api.processTranscript).not.toHaveBeenCalled();
  });

  it("不支持的格式在持久保存前拒绝，保留手工正文", async () => {
    const read = vi.fn(async () => bytes("不应读取"));
    await render();
    await fill("已有手工正文");
    await upload([file("不支持.pdf", "", read)]);
    expect(read).not.toHaveBeenCalled();
    expect(storeDraftFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain("不支持的文件格式");
    expect(textarea().value).toBe("已有手工正文");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    expect(api.processTranscript).not.toHaveBeenCalled();
  });

  it("单份正文恰好达到上限仍可用，追加后按合并总长阻止生成，移除后恢复", async () => {
    const boundary = "A".repeat(MAX_VISIT_MATERIAL_LENGTH);
    await render();
    await upload([file("边界.txt", boundary)]);
    expect(textarea().value.length).toBe(MAX_VISIT_MATERIAL_LENGTH);
    expect(button("使用 AI 生成客户知识包").disabled).toBe(false);
    await upload([file("超出.md", "B")]);
    expect(host.textContent).toContain("合并正文超过长度限制");
    expect(button("使用 AI 生成客户知识包").disabled).toBe(true);
    expect(api.processTranscript).not.toHaveBeenCalled();
    await remove("超出.md");
    expect(textarea().value.length).toBe(MAX_VISIT_MATERIAL_LENGTH);
    expect(button("使用 AI 生成客户知识包").disabled).toBe(false);
  });
});
