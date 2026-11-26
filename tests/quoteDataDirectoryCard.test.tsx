// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  isAdmin: true,
  status: {
    enabled: true,
    configured: true,
    autoMemoryEnabled: false,
    gateway: "http://127.0.0.1:18080",
    knowledgeId: "kb-1",
    memoryRepositoryId: "repo-1",
    memoryAgentShortCode: "mem",
  } as Record<string, unknown> | null,
  files: { count: 2, files: [] as Array<Record<string, unknown>> },
  memories: { total: 1, pageNum: 1, pageSize: 20, memories: [] as Array<Record<string, unknown>> },
  invalidate: vi.fn(),
  preview: vi.fn(),
  deleteFile: vi.fn(),
  updateMemory: vi.fn(),
  deleteMemories: vi.fn(),
  retry: vi.fn(),
  lastFilesInput: null as Record<string, unknown> | null,
  lastMemoriesInput: null as Record<string, unknown> | null,
}));

vi.mock("../src/providers/trpc", () => ({
  trpc: {
    useUtils: () => ({
      openjiuwenData: {
        invalidate: api.invalidate,
        knowledgeFilePreview: { fetch: api.preview },
        knowledgeFiles: { invalidate: api.invalidate },
        memories: { invalidate: api.invalidate },
        memoryJobs: { invalidate: api.invalidate },
      },
    }),
    openjiuwenData: {
      status: { useQuery: () => ({ data: api.status, isLoading: false, error: null, isFetching: false }) },
      knowledgeFiles: { useQuery: (input: Record<string, unknown>) => { api.lastFilesInput = input; return { data: api.files, isLoading: false, error: null, isFetching: false }; } },
      memories: { useQuery: (input: Record<string, unknown>) => { api.lastMemoriesInput = input; return { data: api.memories, isLoading: false, error: null, isFetching: false }; } },
      memoryJobs: { useQuery: () => ({ data: { enabled: false, jobs: [] }, isLoading: false, error: null }) },
      deleteKnowledgeFile: { useMutation: () => ({ isPending: false, mutate: api.deleteFile }) },
      updateMemory: { useMutation: () => ({ isPending: false, mutate: api.updateMemory }) },
      deleteMemories: { useMutation: () => ({ isPending: false, mutate: api.deleteMemories }) },
      retryMemoryJob: { useMutation: () => ({ isPending: false, mutate: api.retry }) },
    },
  },
}));

import { DataDirectoryCard } from "../src/components/settings/DataDirectoryCard";
import { AppProviders } from "./support/AppProviders";

let host: HTMLDivElement;
let root: Root;

async function render(isAdmin = true) {
  await act(async () => {
    root.render(<AppProviders><DataDirectoryCard isAdmin={isAdmin} /></AppProviders>);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.files = {
    count: 2,
    files: [
      { fileId: "f1", name: "渠道画像数据.xlsx", type: "xlsx", size: 1024, status: "SUCCESS", tags: [], createdAtMs: null, updatedAtMs: 1000 },
      { fileId: "f2", name: "package.xlsx", type: "xlsx", size: 2048, status: "ERROR", tags: [], createdAtMs: null, updatedAtMs: 2000 },
    ],
  };
  api.memories = {
    total: 1, pageNum: 1, pageSize: 20,
    memories: [{ memoryId: "m1", content: "FDE报价口径（2026-11-20）：运维服务报价，金额档 10–20 万", type: "fact", updatedAtMs: 3000 }],
  };
  api.status = {
    enabled: true, configured: true, autoMemoryEnabled: false, gateway: "http://127.0.0.1:18080",
    knowledgeId: "kb-1", memoryRepositoryId: "repo-1", memoryAgentShortCode: "mem",
  };
  api.lastFilesInput = null;
  api.lastMemoriesInput = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("DataDirectoryCard", () => {
  it("非管理员不渲染", async () => {
    await render(false);
    expect(host.textContent).toBe("");
  });

  it("展示知识库文件状态与记忆条目", async () => {
    await render();
    expect(host.textContent).toContain("中台数据目录");
    expect(host.textContent).toContain("渠道画像数据.xlsx");
    expect(host.textContent).toContain("已解析");
    expect(host.textContent).toContain("解析失败");
    expect(host.textContent).toContain("FDE报价口径");
    expect(host.textContent).toContain("知识库 2 个文件 · 本页 1 失败");
  });

  it("多来源可分页并可切换，查询带上来源与分页参数", async () => {
    api.status = {
      enabled: true, configured: true, autoMemoryEnabled: false, gateway: "http://127.0.0.1:18080",
      knowledgeId: "kb-1",
      knowledgeBases: [{ id: "kb-1", label: "知识库 A" }, { id: "kb-2", label: "知识库 B" }],
      memoryRepositoryId: "repo-1",
      memoryRepositories: [{ id: "repo-1", label: "记忆库 A" }, { id: "repo-2", label: "记忆库 B" }],
      memoryAgentShortCode: "mem",
    };
    api.files = {
      count: 45,
      files: [{ fileId: "f1", name: "渠道画像数据.xlsx", type: "xlsx", size: 1024, status: "SUCCESS", tags: [], createdAtMs: null, updatedAtMs: 1000 }],
    };
    api.memories = {
      total: 41, pageNum: 1, pageSize: 20,
      memories: [{ memoryId: "m1", content: "FDE报价口径", type: "fact", updatedAtMs: 3000 }],
    };
    await render();
    expect(host.textContent).toContain("知识库来源");
    expect(host.textContent).toContain("记忆库来源");
    expect(host.textContent).toContain("第 1 / 3 页 · 共 45 条");
    expect(host.textContent).toContain("第 1 / 3 页 · 共 41 条");
    expect(api.lastFilesInput).toMatchObject({ knowledgeId: "kb-1", offset: 0, limit: 20 });
    expect(api.lastMemoriesInput).toMatchObject({ repoId: "repo-1", pageNum: 1, pageSize: 20 });

    const [knowledgeSelect] = Array.from(host.querySelectorAll("select"));
    await act(async () => {
      knowledgeSelect.value = "kb-2";
      knowledgeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.lastFilesInput).toMatchObject({ knowledgeId: "kb-2", offset: 0, limit: 20 });

    const nextPage = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === "下一页");
    await act(async () => { nextPage?.click(); });
    expect(api.lastFilesInput).toMatchObject({ knowledgeId: "kb-2", offset: 20, limit: 20 });
  });

  it("配置缺失时显示阻断提示", async () => {
    api.status = {
      enabled: true, configured: false, autoMemoryEnabled: false, gateway: null,
      knowledgeId: null, memoryRepositoryId: null, memoryAgentShortCode: null,
    };
    await render();
    expect(host.textContent).toContain("AI 中台尚未配置");
  });
});
