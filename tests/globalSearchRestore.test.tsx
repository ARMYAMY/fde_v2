// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  userId: 1,
  isAdmin: false,
  ask: vi.fn(),
  invalidate: vi.fn(),
  globalSearchInputs: [] as Array<Record<string, unknown>>,
  results: [] as unknown[],
}));

vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({ knowledgeBase: { status: { invalidate: api.invalidate } } }),
    aggregate: {
      globalSearch: {
        useQuery: (input: Record<string, unknown>) => {
          api.globalSearchInputs.push(input);
          return { data: { results: api.results }, isFetching: false };
        },
      },
    },
    knowledgeBase: {
      status: { useQuery: () => ({ data: { totalChunks: 4, pendingSync: 0 } }) },
      ask: { useMutation: () => ({ data: undefined, error: null, isPending: false, mutate: api.ask }) },
      rebuild: { useMutation: () => ({ isPending: false, mutate: vi.fn() }) },
    },
  },
}));

vi.mock("../src/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: api.userId }, isAdmin: api.isAdmin }),
}));

import GlobalSearch from "../src/pages/GlobalSearch";
import { AppProviders } from "./support/AppProviders";

const keyFor = (userId: number) => `fde:global-search:v1:${userId}`;

const aiSnapshot = {
  mode: "ai",
  query: "哪些客户超过30天没推进？",
  activeType: "risk",
  ask: {
    answer: "有 3 家客户超过 30 天未推进，主要原因是预算审批延迟。",
    sources: [
      {
        id: 1,
        sourceType: "customer_profile",
        sourceId: 2,
        customerName: "华东制造",
        title: "华东制造客户资料",
        excerpt: "最近一次拜访停留在 45 天前。",
        sourceUpdatedAt: 1760000000,
        href: "/customers/华东制造",
      },
    ],
    routeType: "hybrid",
    degraded: false,
  },
};

let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount() {
  const currentHost = document.createElement("div");
  document.body.appendChild(currentHost);
  host = currentHost;
  root = createRoot(currentHost);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <AppProviders>
          <GlobalSearch />
        </AppProviders>
      </MemoryRouter>,
    );
  });
}

async function unmount() {
  if (!root) return;
  await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
}

function input(): HTMLInputElement {
  const element = host?.querySelector("input");
  if (!element) throw new Error("Missing search input");
  return element as HTMLInputElement;
}

function writeSnapshot(userId: number, snapshot: Record<string, unknown>) {
  sessionStorage.setItem(keyFor(userId), JSON.stringify(snapshot));
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessionStorage.clear();
  api.userId = 1;
  api.globalSearchInputs = [];
  api.results = [];
});

afterEach(async () => {
  await unmount();
  sessionStorage.clear();
});

describe("全局搜索返回后的状态恢复", () => {
  it("恢复 AI 模式的输入、回答与来源，且挂载时不自动重发提问", async () => {
    writeSnapshot(1, aiSnapshot);
    await mount();

    expect(input().value).toBe(aiSnapshot.query);
    expect(host!.textContent).toContain("AI 回答");
    expect(host!.textContent).toContain(aiSnapshot.ask.answer);
    expect(host!.textContent).toContain("华东制造客户资料");
    expect(api.ask).not.toHaveBeenCalled();
  });

  it("从来源页返回（卸载重挂）后仍恢复回答，ask 调用次数不变", async () => {
    writeSnapshot(1, aiSnapshot);
    await mount();
    expect(input().value).toBe(aiSnapshot.query);
    expect(host!.textContent).toContain("AI 回答");
    expect(api.ask).toHaveBeenCalledTimes(0);

    await unmount();
    await mount();

    expect(input().value).toBe(aiSnapshot.query);
    expect(host!.textContent).toContain(aiSnapshot.ask.answer);
    expect(api.ask).toHaveBeenCalledTimes(0);
  });

  it("切换用户后不读取上一账号的快照", async () => {
    writeSnapshot(1, aiSnapshot);
    await mount();
    expect(host!.textContent).toContain(aiSnapshot.ask.answer);

    await unmount();
    api.userId = 2;
    await mount();

    expect(input().value).toBe("");
    expect(host!.textContent).not.toContain("AI 回答");
    expect(host!.textContent).not.toContain(aiSnapshot.ask.answer);
    expect(api.ask).toHaveBeenCalledTimes(0);
    expect(sessionStorage.getItem(keyFor(1))).not.toBeNull();
  });

  it("关键词模式恢复后第一次查询即使用恢复词，避免 300ms 空白", async () => {
    writeSnapshot(1, { mode: "keyword", query: "华东制造", activeType: "all", ask: null });
    await mount();

    expect(input().value).toBe("华东制造");
    expect(api.globalSearchInputs[0]).toEqual({ query: "华东制造" });
  });
});
