// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPath, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppShell from "../src/components/layout/AppShell";
import ProcessRecording from "../src/pages/ProcessRecording";

vi.mock("mammoth", () => ({ default: { extractRawText: vi.fn() } }));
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
    useUtils: () => ({ customer: { list: { invalidate: vi.fn() } } }),
    accessRequest: { pendingCount: { useQuery: () => ({ data: { pendingCount: 0 } }) } },
    userAdmin: { pendingCount: { useQuery: () => ({}) } },
    actionItem: { myStats: { useQuery: () => ({}) } },
    project: { featureFlags: { useQuery: () => ({ data: { projectSpace: true } }) } },
    customerGroup: { list: { useQuery: () => ({ data: [] }) } },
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
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

async function open(entry: string | { pathname: string; state: { knowledgePackFrom: unknown } }) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/customers" element={<CurrentRoute />} />
            <Route path="/customers/:customerId" element={<CurrentRoute />} />
            <Route path="/projects/:projectId/*" element={<CurrentRoute />} />
            <Route path="/process-recording" element={<ProcessRecording />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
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
