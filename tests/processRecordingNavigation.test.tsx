// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPath, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppShell from "../src/components/layout/AppShell";
import ProcessRecording from "../src/pages/ProcessRecording";
import { AppProviders } from "./support/AppProviders";
import { initialState } from "../src/features/knowledge-pack/recordingDraft";
import type { RecordingDraft } from "../src/features/knowledge-pack/recordingDraft";

const archives = vi.hoisted(() => ({
  list: vi.fn(), read: vi.fn(),
  protect: vi.fn(async (userId: number, state: RecordingDraft) => ({ id: "protected", userId, savedAt: 1, state })),
}));

vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
vi.mock("../src/features/knowledge-pack/draftArchive", () => ({
  archiveDraft: archives.protect, listArchivedDrafts: archives.list, readArchivedDraft: archives.read,
  commitDraftFiles: vi.fn(async (_userId: number, state: RecordingDraft, accept: (state: RecordingDraft) => boolean) => accept(state) ? state : null),
  hydrateDraft: vi.fn(async (_userId: number, state: RecordingDraft) => state),
  storeDraftFile: vi.fn(async () => "fixture-file"), readDraftFile: vi.fn(async () => null),
}));
vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, username: "tester", role: "member" },
    isLoggedIn: true,
    isAdmin: false,
    logout: vi.fn(),
  }),
}));
vi.mock("../src/hooks/useAiServiceStatus", () => ({
  useAiServiceStatus: () => ({ available: true, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({
      customer: { list: { invalidate: vi.fn() } },
      client: { customerGroup: {
        getMaster: { query: vi.fn(async ({ groupId }: { groupId: number }) => ({ id: groupId })) },
        directory: { query: vi.fn(async () => [{ id: 10, name: "客户甲", industry: "制造业" }]) },
      } },
    }),
    accessRequest: { pendingCount: { useQuery: () => ({ data: { pendingCount: 0 } }) } },
    userAdmin: { pendingCount: { useQuery: () => ({}) } },
    actionItem: { myStats: { useQuery: () => ({}) } },
    project: { featureFlags: { useQuery: () => ({ data: { projectSpace: true } }) } },
    customerGroup: { directory: { useQuery: () => ({ data: [] }) } },
    customer: {
      list: { useQuery: () => ({ data: [] }) },
      createFromPack: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));

function CurrentRoute() {
  return <output>{createPath(useLocation())}</output>;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  archives.list.mockResolvedValue([]); archives.read.mockResolvedValue(null);
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

type Entry = string | { pathname: string; key?: string; state: { knowledgePackFrom: unknown } };

async function open(entry: Entry) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/customers" element={<CurrentRoute />} />
            <Route path="/customers/:customerId" element={<CurrentRoute />} />
            <Route path="/projects/:projectId/*" element={<CurrentRoute />} />
            <Route path="/process-recording" element={<AppProviders><ProcessRecording /></AppProviders>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
}

async function refresh(entry: Entry) {
  await act(async () => root.unmount());
  root = createRoot(host);
  await open(entry);
}

async function clickButton(label: string) {
  const target = Array.from(document.body.querySelectorAll("button")).find(button => button.textContent?.trim() === label);
  expect(target, label).toBeDefined();
  await act(async () => { target!.click(); });
}

async function openKnowledgePackFromSidebar() {
  const item = Array.from(host.querySelectorAll("nav button"))
    .find(button => button.textContent === "知识包生成") as HTMLButtonElement;
  expect(item).toBeDefined();
  await act(async () => { item.click(); });
}

async function followReturnLink(label: string, destination: string) {
  const back = host.querySelector<HTMLAnchorElement>("main a");
  expect(back?.textContent).toBe(label);
  expect(back?.getAttribute("href")).toBe(destination);
  await act(async () => { back!.click(); });
  expect(host.querySelector("output")?.textContent).toBe(destination);
}

describe("#66 知识包生成页返回来源", () => {
  it.each([
    [`/customers/${encodeURIComponent("测试客户甲")}`, "返回客户详情"],
    ["/projects/42?tab=sources#materials", "返回项目详情"],
    ["/projects/42/sources?view=stage#materials", "返回项目详情"],
    ["/projects/42/plan", "返回项目详情"],
    ["/projects/42/timeline/?view=week#milestones", "返回项目详情"],
  ])("从 %s 通过侧栏进入后可以返回", async (source, label) => {
    await open(source);
    await openKnowledgePackFromSidebar();
    await openKnowledgePackFromSidebar();
    await followReturnLink(label, source);
  });

  it("直接打开时默认返回客户总览", async () => {
    await open("/process-recording");
    await followReturnLink("返回客户总览", "/customers");
  });

  it.each([
    ["/projects/42/sources?view=stage#materials", "返回项目详情"],
    ["/customers/profile?groupId=20&view=visits&visit=visit-b#materials", "返回客户详情"],
  ])("已有草稿从新来源 %s 进入后，返回与刷新都保留新来源", async (source, label) => {
    localStorage.setItem("fde_generate_state:1", JSON.stringify({ ...initialState,
      customerName: "客户甲", mode: "text", textInput: "仍须保留的甲客户正文",
      returnTo: "/customers/profile?groupId=10&view=overview", handledContextKey: "older-entry",
    }));
    const entry = { pathname: "/process-recording", key: "new-source-entry", state: { knowledgePackFrom: source } };
    await open(entry);
    expect(host.querySelector("main a")?.getAttribute("href")).toBe(source);
    expect(JSON.parse(localStorage.getItem("fde_generate_state:1")!)).toMatchObject({
      returnTo: source, textInput: "仍须保留的甲客户正文",
    });
    await refresh(entry);
    await followReturnLink(label, source);
  });

  it("在新来源显式恢复甲客户归档后，刷新继续返回归档的完整来源", async () => {
    const source = "/projects/42/sources?view=stage#materials";
    const original = "/customers/profile?groupId=10&view=talktracks&visit=visit-a#source";
    const state: RecordingDraft = { ...initialState, customerGroupId: 10, customerName: "客户甲",
      customerIndustry: "制造业", mode: "text", textInput: "归档中的甲客户正文", returnTo: original };
    const saved = { id: "archive-a", userId: 1, savedAt: 1, state };
    archives.list.mockResolvedValue([saved]); archives.read.mockResolvedValue(saved);
    localStorage.setItem("fde_generate_state:1", JSON.stringify({ ...state, handledContextKey: "older-entry" }));
    const entry = { pathname: "/process-recording", key: "restore-source-entry", state: { knowledgePackFrom: source } };
    await open(entry);
    expect(host.querySelector("main a")?.getAttribute("href")).toBe(source);
    await clickButton("已归档草稿");
    await clickButton("恢复草稿");
    await clickButton("归档并恢复");
    expect(archives.protect).toHaveBeenCalledWith(1, expect.objectContaining({ returnTo: source }));
    expect(host.querySelector("main a")?.getAttribute("href")).toBe(original);
    expect(JSON.parse(localStorage.getItem("fde_generate_state:1")!)).toMatchObject({
      returnTo: original, textInput: "归档中的甲客户正文",
    });
    await refresh(entry);
    await followReturnLink("返回客户详情", original);
  });

  it.each([
    "https://example.test/projects/42",
    "//example.test/customers/42",
    "/settings",
    "/projects/42/other",
    "/projects/42/sources/extra",
    "/projects/42/%2e%2e",
    "/projects/0/plan",
    "/customers/acme/sources",
    "/projects/%2e%2e",
    42,
  ])("遇到不支持的来源 %s 时返回客户总览", async source => {
    await open({ pathname: "/process-recording", state: { knowledgePackFrom: source } });
    await followReturnLink("返回客户总览", "/customers");
  });
});
