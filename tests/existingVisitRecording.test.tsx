// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomerCommitmentSnapshot } from "../contracts/customerConfirmedCommitments";
import type { MaterialContext } from "../src/components/knowledge-pack/materialContext";

const api = vi.hoisted(() => ({
  result: vi.fn(), readLatest: vi.fn(), save: vi.fn(), append: vi.fn(), organize: vi.fn(), navigate: vi.fn(), invalidate: vi.fn(),
  commitments: vi.fn(),
}));
vi.mock("react-router", () => ({
  useLocation: () => ({ pathname: "/process-recording", search: "" }), useNavigate: () => api.navigate,
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 2 } }) }));
vi.mock("../src/providers/trpc", () => ({ trpc: {
  useUtils: () => ({ visitAnalysis: { materialResult: { invalidate: api.invalidate }, listMaterialBatches: { invalidate: api.invalidate } } }),
  visitAnalysis: {
    getMaterialBatch: { useQuery: () => ({ data: { status: "done", taskId: 5, resultId: 6, content: "合成原文", canOrganize: true,
      visit: { name: "合成客户", slug: "visit-fixture" } }, isLoading: false }) },
    materialResult: { useQuery: () => ({ data: api.result(), isLoading: false, refetch: api.readLatest }) },
    confirmedCommitments: { useQuery: api.commitments },
    reviewMaterialResult: { useMutation: () => ({ mutateAsync: api.save }) },
    listMaterialBatches: { useQuery: () => ({ data: { canOrganize: true, visit: { name: "合成客户", slug: "visit-fixture" } }, isLoading: false }) },
    appendVisitMaterials: { useMutation: () => ({ mutateAsync: api.append }) },
    organizeMaterialBatch: { useMutation: () => ({ mutateAsync: api.organize }) },
  },
} }));

import { ExistingVisitRecording } from "../src/components/knowledge-pack/ExistingVisitRecording";

const ref = { customerGroupId: 1, visitId: 2, batchId: 3, version: 4, taskId: 5, summaryId: 6 };
const context: MaterialContext = { kind: "review", ref: { customerGroupId: 1, visitId: 2, batchId: 3, version: 4 },
  taskId: 5, resultId: 6, returnTo: null };
const appendContext: MaterialContext = { kind: "append", ref: { customerGroupId: 1, visitId: 2 }, returnTo: null };
const reviewKey = `fde-material-review:2:${JSON.stringify(ref)}`;
const appendKey = "fde-material-append:2:1:2";
const summary = (text: string) => ({ customerSnapshot: text, stageSuggestion: "需求分析", newNeeds: [], attitudeChanges: [],
  commitments: { byCustomer: [], byUs: [] }, riskSignals: [] });
const result = (text: string, token: string) => ({
  customerGroupId: ref.customerGroupId, visitId: ref.visitId, batchId: ref.batchId,
  taskId: ref.taskId, summaryId: ref.summaryId, materialVersion: ref.version, analysisVersion: 1,
  summary: summary(text), generatedSummary: summary("原始生成值"),
  candidates: [], delta: null, canReview: true, taskVersion: 10, reviewToken: token });
let server = result("初始服务端结果", "token-0");
let host: HTMLDivElement, root: Root;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function mount(value = context) {
  root = createRoot(host);
  await act(async () => root.render(<ExistingVisitRecording context={value} />));
}
async function refresh(value = context) {
  await act(async () => root.unmount());
  await mount(value);
}
function button(text: string) {
  const found = Array.from(host.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  if (!found) throw Error(`Missing button: ${text}`);
  return found;
}
function draftSnapshot() {
  return host.querySelector('[aria-label="本地核对草稿"] [aria-label="客户现状摘要"]') as HTMLTextAreaElement;
}
async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}
async function fill(element: HTMLInputElement | HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function chooseFile(file: File) {
  const input = host.querySelector('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
function pendingFile(name: string) {
  const read = deferred<string>(), file = new File(["synthetic"], name, { type: "text/plain" });
  Object.defineProperty(file, "text", { value: () => read.promise });
  return { ...read, file };
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  server = result("初始服务端结果", "token-0");
  api.result.mockImplementation(() => server);
  const commitments: CustomerCommitmentSnapshot = {
    ...ref, analysisVersion: server.analysisVersion, archiveSnapshotVersion: "a".repeat(64),
    canReview: true, canWrite: true, items: [], relatedHistory: [],
  };
  api.commitments.mockReturnValue({ data: commitments, error: null, isFetching: false, refetch: vi.fn() });
  api.readLatest.mockImplementation(async () => ({ data: server }));
  api.save.mockImplementation(async (input: { summary: ReturnType<typeof summary> }) => ({ ...server, summary: input.summary, reviewToken: "token-saved" }));
  api.append.mockResolvedValue({ ...appendContext.ref, batchId: 7, version: 2 });
  api.invalidate.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks();
});

it("R1 preserves a stale draft through conflict/refresh, then requires explicit comparison before accepting a new token", async () => {
  await mount();
  expect(api.commitments).toHaveBeenLastCalledWith({ ...ref, currentCandidates: [] },
    expect.objectContaining({ retry: false, staleTime: 0, gcTime: 0 }));
  await fill(draftSnapshot(), "A的本地修改");
  server = result("B已保存的修改", "token-1");
  api.save.mockRejectedValueOnce(Error("CONFLICT：结果已变化"));
  await click(button("确认并保存到原拜访"));
  expect(api.save.mock.calls[0][0]).toMatchObject({ ...ref, expectedReviewToken: "token-0", summary: summary("A的本地修改") });
  await refresh();
  expect(draftSnapshot().value).toBe("A的本地修改");
  expect(JSON.parse(localStorage.getItem(reviewKey)!).token).toBe("token-0");
  await click(button("读取最新结果进行核对"));
  expect((host.querySelector('[aria-label="最新服务端核对结果"] [aria-label="客户现状摘要"]') as HTMLTextAreaElement).value).toBe("B已保存的修改");
  expect(draftSnapshot().value).toBe("A的本地修改");
  expect(JSON.parse(localStorage.getItem(reviewKey)!).token).toBe("token-0");
  expect(api.save).toHaveBeenCalledOnce(); // Reading does not authorize a write.
  await fill(draftSnapshot(), "明确保留A和B的合并结果");
  await click(button("已核对并合并，使用当前草稿"));
  expect(JSON.parse(localStorage.getItem(reviewKey)!)).toEqual({ token: "token-1", summary: summary("明确保留A和B的合并结果") });
  await refresh();
  expect(draftSnapshot().value).toBe("明确保留A和B的合并结果");
  await click(button("确认并保存到原拜访"));
  expect(api.save.mock.calls[1][0]).toMatchObject({ ...ref, expectedReviewToken: "token-1", summary: summary("明确保留A和B的合并结果") });
  expect(localStorage.getItem(reviewKey)).toBeNull();
  expect(api.organize).not.toHaveBeenCalled();
});

it("R1 can explicitly replace a stale draft with the latest result without silently saving", async () => {
  await mount(); await fill(draftSnapshot(), "A旧草稿");
  server = result("B的最新结果", "token-1");
  await refresh(); await click(button("读取最新结果进行核对"));
  await click(button("采用最新结果，替换本地草稿"));
  expect(draftSnapshot().value).toBe("B的最新结果");
  expect(api.save).not.toHaveBeenCalled();
  await refresh();
  expect(draftSnapshot().value).toBe("B的最新结果");
  await click(button("确认并保存到原拜访"));
  expect(api.save.mock.calls[0][0]).toMatchObject({ expectedReviewToken: "token-1", summary: summary("B的最新结果") });
});

it("R1 keeps input and old token on a failed latest-result read and blocks adoption after permission loss", async () => {
  await mount(); await fill(draftSnapshot(), "必须保留");
  api.readLatest.mockRejectedValueOnce(Error("读取暂时失败"));
  await click(button("读取最新结果进行核对"));
  expect(host.textContent).toContain("读取暂时失败");
  expect(JSON.parse(localStorage.getItem(reviewKey)!)).toMatchObject({ token: "token-0", summary: summary("必须保留") });
  api.readLatest.mockResolvedValueOnce({ data: { ...result("最新只读", "token-1"), canReview: false } });
  await click(button("读取最新结果进行核对"));
  expect(button("采用最新结果，替换本地草稿").disabled).toBe(true);
  expect(button("已核对并合并，使用当前草稿").disabled).toBe(true);
  expect(draftSnapshot().value).toBe("必须保留");
  expect(api.save).not.toHaveBeenCalled();
});

it("R2 merges a delayed file into the latest participant draft, restores it after refresh and submits that same form", async () => {
  await mount(appendContext);
  const read = pendingFile("second.txt");
  await chooseFile(read.file);
  await fill(host.querySelector('input:not([type="file"])') as HTMLInputElement, "读取期间填写的参与人");
  expect(button("保存为新批次").disabled).toBe(true);
  await act(async () => read.resolve("第二批新正文"));
  const persisted = JSON.parse(localStorage.getItem(appendKey)!);
  expect(persisted).toMatchObject({ content: "第二批新正文", fileName: "second.txt", participants: "读取期间填写的参与人" });
  await refresh(appendContext);
  expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("第二批新正文");
  expect((host.querySelector('input:not([type="file"])') as HTMLInputElement).value).toBe("读取期间填写的参与人");
  await click(button("保存为新批次"));
  expect(api.append.mock.calls[0][0]).toEqual({ ...appendContext.ref, ...persisted });
  expect(api.organize).not.toHaveBeenCalled();
});

it("R2 ignores a late older file and a read finishing after unmount", async () => {
  await mount(appendContext);
  const older = pendingFile("old.txt"), newer = pendingFile("new.txt");
  await chooseFile(older.file); await chooseFile(newer.file);
  await fill(host.querySelector('input:not([type="file"])') as HTMLInputElement, "最新参与人");
  await act(async () => newer.resolve("较新正文"));
  await act(async () => older.resolve("迟到旧正文"));
  expect(JSON.parse(localStorage.getItem(appendKey)!)).toMatchObject({ content: "较新正文", fileName: "new.txt", participants: "最新参与人" });
  const stale = pendingFile("after-leave.txt"); await chooseFile(stale.file);
  await refresh(appendContext);
  await fill(host.querySelector('input:not([type="file"])') as HTMLInputElement, "重进后的参与人");
  await act(async () => stale.resolve("离开后才读完的正文"));
  expect(JSON.parse(localStorage.getItem(appendKey)!)).toMatchObject({ content: "较新正文", fileName: "new.txt", participants: "重进后的参与人" });
});
