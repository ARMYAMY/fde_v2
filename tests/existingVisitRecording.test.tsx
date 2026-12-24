// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomerCommitmentSnapshot } from "../contracts/customerConfirmedCommitments";
import type { MaterialContext } from "../src/components/knowledge-pack/materialContext";
import type { VisitSummary } from "@contracts/visitAnalysis";
import type { VisitAnalysisCandidate } from "@contracts/visitAnalysisHistory";
import type { CommitmentReviewDraft, CommitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import type { CommitmentReviewContext } from "../src/features/knowledge-pack/CustomerCommitmentReview";

const api = vi.hoisted(() => ({
  result: vi.fn(), readLatest: vi.fn(), save: vi.fn(), append: vi.fn(), organize: vi.fn(), navigate: vi.fn(), invalidate: vi.fn(),
  projection: vi.fn(), readProjection: vi.fn(), accept: vi.fn(), raw: vi.fn(), reviewBindings: vi.fn(), reviewUnavailable: vi.fn(),
  drafts: [] as CommitmentReviewDraft[], reviewContext: null as CommitmentReviewContext | null,
  commitments: vi.fn(),
}));
vi.mock("react-router", () => ({
  useLocation: () => ({ pathname: "/process-recording", search: "" }), useNavigate: () => api.navigate,
  Link: ({ to, children }: { to: string; children?: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 2 } }) }));
vi.mock("../src/providers/trpc", () => ({ trpc: {
  useUtils: () => ({
    client: { visitAnalysis: { getMaterialBatch: { query: api.raw } } },
    visitAnalysis: { materialResult: { invalidate: api.invalidate }, listMaterialBatches: { invalidate: api.invalidate },
      confirmedCommitments: { invalidate: api.invalidate } },
    candidate: { materialCandidates: { invalidate: api.invalidate }, inbox: { invalidate: api.invalidate } },
    actionItem: { confirmedArchive: { invalidate: api.invalidate }, commitmentSource: { invalidate: api.invalidate },
      list: { invalidate: api.invalidate }, listByVisit: { invalidate: api.invalidate }, myStats: { invalidate: api.invalidate },
      listMyTasks: { invalidate: api.invalidate } },
  }),
  candidate: {
    materialCandidates: { useQuery: () => ({ data: api.projection(), isFetching: false, refetch: api.readProjection }) },
    reviewCommitments: { useMutation: () => ({ mutateAsync: api.accept }) },
  },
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
vi.mock("../src/features/knowledge-pack/CustomerCommitmentReview", () => ({
  CustomerCommitmentReview: ({ onReviewChange, disabled, candidateBindings, unavailableCandidateIds }: {
    onReviewChange?: (drafts: readonly CommitmentReviewDraft[], context: CommitmentReviewContext | null) => void;
    disabled?: boolean;
    candidateBindings?: readonly { candidateId: string; operation: string | null; targetEntityId: number | null }[];
    unavailableCandidateIds?: readonly string[];
  }) => {
    api.reviewBindings(candidateBindings);
    api.reviewUnavailable(unavailableCandidateIds);
    return <button type="button" disabled={disabled} onClick={() => onReviewChange?.(api.drafts, api.reviewContext)}>选择合成承诺处置</button>;
  },
}));

import { ExistingVisitRecording } from "../src/components/knowledge-pack/ExistingVisitRecording";

const ref = { customerGroupId: 1, visitId: 2, batchId: 3, version: 4, taskId: 5, summaryId: 6 };
const context: MaterialContext = { kind: "review", ref: { customerGroupId: 1, visitId: 2, batchId: 3, version: 4 },
  taskId: 5, resultId: 6, returnTo: null };
const appendContext: MaterialContext = { kind: "append", ref: { customerGroupId: 1, visitId: 2 }, returnTo: null };
const reviewKey = `fde-material-review:2:${JSON.stringify(ref)}`;
const appendKey = "fde-material-append:2:1:2";
const acceptanceKey = `fde-material-acceptance:2:${JSON.stringify(ref)}`;
const summary = (text: string): VisitSummary => ({ customerSnapshot: text, stageSuggestion: "需求分析", newNeeds: [], attitudeChanges: [],
  commitments: { byCustomer: [], byUs: [] }, riskSignals: [] });
const result = (text: string, token: string) => ({ ...ref, materialVersion: ref.version, analysisVersion: 2, summary: summary(text), generatedSummary: summary("原始生成值"),
  candidates: [] as VisitAnalysisCandidate[], delta: null, canReview: true, taskVersion: 10, reviewToken: token });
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
  api.projection.mockReset().mockReturnValue({ items: [] });
  api.readProjection.mockImplementation(async () => ({ data: api.projection() }));
  api.accept.mockReset().mockImplementation(async (request: CommitmentReviewInput) => ({ success: true, summaryId: request.summaryId,
    reviewToken: "c".repeat(64), decisions: request.decisions.map(decision => ({ ...decision, extractionCandidateId: 77, version: 8, actionItemId: 90 })) }));
  api.raw.mockResolvedValue({ ...ref, content: "合成原文", fileName: null });
  api.drafts = []; api.reviewContext = null;
  api.invalidate.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); vi.unstubAllGlobals(); host.remove(); localStorage.clear(); vi.restoreAllMocks();
});

it("R1 preserves a stale draft through conflict/refresh, then requires explicit comparison before accepting a new token", async () => {
  await mount();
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

function prepareAcceptance() {
  server = result("核对中的承诺", "a".repeat(64));
  const entry = { content: "合成客户承诺提供清单", dueDate: null, evidence: { quote: "客户提供清单的固定依据" },
    suggestedRole: "sales" as const, suggestedPriority: "normal" as const, suggestionReason: "合成建议", existingItemId: null };
  server.summary.commitments.byCustomer = [entry];
  server.generatedSummary = structuredClone(server.summary);
  server.candidates = [{ id: "commitment:customer:0", category: "commitment", content: entry.content, owner: "customer", dueDate: null,
    evidence: { materialVersion: ref.version, quote: entry.evidence.quote, start: 0, end: entry.evidence.quote.length } }];
  api.projection.mockReturnValue({ items: [{ candidateId: "commitment:customer:0", extractionCandidateId: 77,
    version: 7, status: "pending", decision: null, acceptedEntityId: null, reason: null,
    operation: "create", targetEntityId: null, hasFixedBinding: true }] });
  api.drafts = [{ candidateId: "commitment:customer:0", candidateVersion: server.analysisVersion, operation: "create" }];
  api.reviewContext = { archiveSnapshotVersion: "b".repeat(64), reviewKey: "fixed-archive-round" };
}

it("R3 binds the selected fixed analysis, archive and actual candidate version into the acceptance request", async () => {
  prepareAcceptance();
  await mount();
  expect(api.reviewBindings).toHaveBeenLastCalledWith(api.projection().items);
  expect(api.reviewBindings.mock.lastCall?.[0]).toMatchObject([
    { candidateId: "commitment:customer:0", operation: "create", targetEntityId: null },
  ]);
  expect(button("确认采用并保存").disabled).toBe(true);
  await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(false);
  await click(button("确认采用并保存"));
  expect(api.accept).toHaveBeenCalledOnce();
  expect(api.accept.mock.calls[0][0]).toEqual({
    ...ref, analysisVersion: 2, expectedTaskVersion: 10, expectedReviewToken: "a".repeat(64),
    archiveSnapshotVersion: "b".repeat(64), summary: server.summary,
    decisions: [{ candidateId: "commitment:customer:0", candidateVersion: 2, operation: "create", expectedCandidateVersion: 7 }],
  });
  expect(host.textContent).toContain("已采用 1 项，暂缓 0 项");
  expect(localStorage.getItem(acceptanceKey)).toBeNull();
  expect(api.save).not.toHaveBeenCalled();
});

it("R3 keeps a legacy candidate with a readable version out of adoption while preserving its deferral", async () => {
  prepareAcceptance();
  api.projection.mockReturnValue({ items: [{ candidateId: "commitment:customer:0", extractionCandidateId: 77,
    version: 7, status: "pending", decision: null, acceptedEntityId: null, reason: null,
    operation: "create", targetEntityId: null, hasFixedBinding: false }] });
  await mount();
  expect(api.reviewUnavailable).toHaveBeenLastCalledWith(["commitment:customer:0"]);
  await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(true);
  await click(button("确认采用并保存"));
  expect(api.accept).not.toHaveBeenCalled();
  expect(localStorage.getItem(acceptanceKey)).toBeNull();

  api.drafts = [{ candidateId: "commitment:customer:0", candidateVersion: server.analysisVersion, operation: "defer" }];
  await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(false);
  await click(button("确认采用并保存"));
  expect(api.accept).toHaveBeenCalledOnce();
  expect(api.accept.mock.calls[0][0].decisions).toEqual([
    { candidateId: "commitment:customer:0", candidateVersion: 2, operation: "defer", expectedCandidateVersion: 7 },
  ]);
  expect(host.textContent).toContain("已采用 0 项，暂缓 1 项");
  expect(api.save).not.toHaveBeenCalled();
});

it.each([
  { name: "create from attach", operation: "attach_evidence", targetEntityId: 90, draftOperation: "create" },
  { name: "create with target", operation: "create", targetEntityId: 90, draftOperation: "create" },
  { name: "attach from create", operation: "create", targetEntityId: null, draftOperation: "attach_evidence" },
  { name: "attach to another target", operation: "attach_evidence", targetEntityId: 91, draftOperation: "attach_evidence" },
] as const)("R3 refuses $name drafts before enabling adoption and still permits deferral", async ({ operation, targetEntityId, draftOperation }) => {
  prepareAcceptance();
  api.projection.mockReturnValue({ items: [{ candidateId: "commitment:customer:0", extractionCandidateId: 77,
    version: 7, status: "pending", decision: null, acceptedEntityId: null, reason: null,
    operation, targetEntityId, hasFixedBinding: true }] });
  api.drafts = draftOperation === "create"
    ? [{ candidateId: "commitment:customer:0", candidateVersion: server.analysisVersion, operation: "create" }]
    : [{ candidateId: "commitment:customer:0", candidateVersion: server.analysisVersion,
      operation: "attach_evidence", targetId: 90, targetVersion: 2 }];
  await mount();
  await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(true);
  await click(button("确认采用并保存"));
  expect(api.accept).not.toHaveBeenCalled();
  expect(localStorage.getItem(acceptanceKey)).toBeNull();
  api.drafts = [{ candidateId: "commitment:customer:0", candidateVersion: server.analysisVersion, operation: "defer" }];
  await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(false);
  await click(button("确认采用并保存"));
  expect(api.accept).toHaveBeenCalledOnce();
  expect(api.accept.mock.calls[0][0].decisions).toEqual([
    { candidateId: "commitment:customer:0", candidateVersion: 2, operation: "defer", expectedCandidateVersion: 7 },
  ]);
});

it("R3 restores the complete lost-response request after refresh and retries its original versions", async () => {
  prepareAcceptance();
  api.accept.mockRejectedValueOnce(Error("合成采用响应丢失"));
  await mount(); await click(button("选择合成承诺处置")); await click(button("确认采用并保存"));
  const original = structuredClone(api.accept.mock.calls[0][0]);
  expect(JSON.parse(localStorage.getItem(acceptanceKey)!).request).toEqual(original);
  expect(host.textContent).toContain("原采用请求和核对草稿已保留");
  server = { ...server, reviewToken: "d".repeat(64), taskVersion: 11 };
  api.projection.mockReturnValue({ items: [{ candidateId: "commitment:customer:0", extractionCandidateId: 77,
    version: 12, status: "accepted", decision: null, acceptedEntityId: 90, reason: null,
    operation: "create", targetEntityId: null, hasFixedBinding: true }] });
  await refresh();
  expect(button("确认采用并保存").disabled).toBe(true);
  expect(button("选择合成承诺处置").disabled).toBe(true);
  await click(button("核对原采用请求"));
  expect(api.accept.mock.calls[1][0]).toEqual(original);
  expect(api.accept.mock.calls[1][0]).toMatchObject({ expectedTaskVersion: 10, expectedReviewToken: "a".repeat(64),
    decisions: [{ expectedCandidateVersion: 7 }] });
  expect(localStorage.getItem(acceptanceKey)).toBeNull();
  expect(api.save).not.toHaveBeenCalled();
});

it("R3 invalidates an old selection when the server candidate version changes and requires a new explicit choice", async () => {
  prepareAcceptance();
  await mount(); await click(button("选择合成承诺处置"));
  expect(button("确认采用并保存").disabled).toBe(false);
  api.projection.mockReturnValue({ items: [{ candidateId: "commitment:customer:0", extractionCandidateId: 77,
    version: 8, status: "pending", decision: "defer", acceptedEntityId: null, reason: null,
    operation: "create", targetEntityId: null, hasFixedBinding: true }] });
  await act(async () => root.render(<ExistingVisitRecording context={context} />));
  expect(button("确认采用并保存").disabled).toBe(true);
  await click(button("确认采用并保存"));
  expect(api.accept).not.toHaveBeenCalled();
  await click(button("选择合成承诺处置")); await click(button("确认采用并保存"));
  expect(api.accept).toHaveBeenCalledOnce();
  expect(api.accept.mock.calls[0][0].decisions[0].expectedCandidateVersion).toBe(8);
});

it("R3 continues adoption when local request storage is full and retries the same in-memory body", async () => {
  prepareAcceptance();
  api.accept.mockRejectedValueOnce(Error("合成采用响应暂不可确认"));
  await mount(); await click(button("选择合成承诺处置"));
  const storage = localStorage;
  const write = vi.fn((key: string, value: string) => {
    if (key === acceptanceKey) throw new DOMException("Full", "QuotaExceededError");
    storage.setItem(key, value);
  });
  vi.stubGlobal("localStorage", { getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage), setItem: write });
  await click(button("确认采用并保存"));
  expect(api.accept).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][0]).toBe(acceptanceKey);
  expect(host.textContent).toContain("原采用请求已保留在当前页面，浏览器存储不可用");
  expect(storage.getItem(acceptanceKey)).toBeNull();
  const original = structuredClone(api.accept.mock.calls[0][0]);
  await click(button("核对原采用请求"));
  expect(api.accept).toHaveBeenCalledTimes(2);
  expect(api.accept.mock.calls[1][0]).toEqual(original);
  expect(write).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("已采用 1 项，暂缓 0 项");
  expect(api.save).not.toHaveBeenCalled();
});
