import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getKnowledgeFileContent,
  listKnowledgeBases,
  listKnowledgeFiles,
  listMemories,
  listMemoriesViaBridge,
  uploadKnowledgeFile,
  deleteKnowledgeFile,
} from "./openjiuwenData";
import { __setCachedToken, type OpenJiuwenConfig } from "./openjiuwen";

const config: OpenJiuwenConfig = {
  authBase: "http://127.0.0.1:18083",
  realm: "test",
  clientId: "client",
  clientSecret: "secret",
  gateway: "http://127.0.0.1:18080",
  shortCode: "agent",
  workspaceId: "ws-1",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function tokenResponse() {
  return json({ access_token: "token-1", expires_in: 300 });
}

afterEach(() => {
  __setCachedToken(null);
  vi.unstubAllGlobals();
});

describe("openjiuwenData 平台请求", () => {
  it("读取知识库文件时按 workspace_id 调用 v1 接口并解析文件字段", async () => {
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      return json({
        count: 2,
        file_info_list: [
          { file_id: "f1", file_name: "渠道画像数据.xlsx", file_type: "xlsx", file_size: 10, file_status: "SUCCESS", file_tags: [], update_time: 100 },
          { file_id: "f2", file_name: "package.xlsx", file_type: "xlsx", file_size: 20, file_status: "ERROR", file_tags: ["t"] },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchImpl);

    const result = await listKnowledgeFiles(config, { knowledgeId: "kb-1", workspaceId: "ws-1", offset: 0, limit: 20 });
    expect(result.count).toBe(2);
    expect(result.files[0]).toMatchObject({ fileId: "f1", name: "渠道画像数据.xlsx", status: "SUCCESS" });
    expect(result.files[1]).toMatchObject({ fileId: "f2", status: "ERROR", tags: ["t"] });
    const fileCall = fetchImpl.mock.calls.map(call => String(call[0])).find(url => url.includes("/knowledges/kb-1/files"));
    expect(fileCall).toContain("/v1/0/agent-manager/knowledges/kb-1/files");
    expect(fileCall).toContain("workspace_id=ws-1");
  });

  it("知识库目录走 v2 knowledge-bases 并返回名称与 ID", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      calls.push(url);
      return json({ total: 2, items: [
        { knowledge_base_id: "kb-a", name: "FDE工作台", description: "FDE 交付资料" },
        { knowledge_base_id: "kb-b", name: "", description: "" },
      ] });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const result = await listKnowledgeBases(config, { workspaceId: "ws-1" });
    expect(result).toEqual([
      { kbId: "kb-a", name: "FDE工作台", description: "FDE 交付资料" },
      { kbId: "kb-b", name: "", description: "" },
    ]);
    expect(calls[0]).toContain("/v2/0/agent-manager/knowledge-bases");
    expect(calls[0]).toContain("workspace_id=ws-1");
  });

  it("记忆列表走 v2 路径并解析条目", async () => {
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      return json({ total: 2, page_num: 1, page_size: 20, items: [
        { memory_id: "m1", content: "报价口径 A", memory_type: "fact", update_time: 200 },
        { memory_id: "m2", content: "合同口径 B", type: "fact" },
      ] });
    });
    vi.stubGlobal("fetch", fetchImpl);

    const result = await listMemories(config, { repoId: "repo-1", workspaceId: "ws-1", pageNum: 1, pageSize: 20 });
    expect(result.total).toBe(2);
    expect(result.memories.map(memory => memory.memoryId)).toEqual(["m1", "m2"]);
    expect(result.memories[1].content).toBe("合同口径 B");
    expect(String(fetchImpl.mock.calls[1][0])).toContain("/v2/0/agent-manager/memory-repositories/repo-1/memories");
  });

  it("上传用 multipart 转发，删除用单文件 DELETE", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      if (url.includes("/content")) return new Response("abc", { status: 200 });
      if (init?.method === "DELETE") return json({ ok: true });
      return json({ file_id: "uploaded-1" });
    });
    vi.stubGlobal("fetch", fetchImpl);

    const uploaded = await uploadKnowledgeFile(config, {
      knowledgeId: "kb-1", workspaceId: "ws-1", filename: "report.txt", bytes: Buffer.from("hello"), mimeType: "text/plain",
    });
    expect(uploaded.fileId).toBe("uploaded-1");
    const uploadCall = calls.find(call => call.url.includes("/knowledges/kb-1/files") && call.init?.method === "POST");
    expect(uploadCall?.init?.body).toBeInstanceOf(FormData);

    await deleteKnowledgeFile(config, { knowledgeId: "kb-1", workspaceId: "ws-1", fileId: "f1" });
    const deleteCall = calls.find(call => call.init?.method === "DELETE");
    expect(String(deleteCall?.url)).toContain("/knowledges/kb-1/files/f1");
  });

  it("401 时换 token 重试一次", async () => {
    let filesAttempts = 0;
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      filesAttempts++;
      if (filesAttempts === 1) return json({ error: "unauthorized" }, 401);
      return json({ count: 1, file_info_list: [{ file_id: "f1", file_name: "a.txt", file_type: "txt", file_status: "SUCCESS" }] });
    });
    vi.stubGlobal("fetch", fetchImpl);

    const result = await listKnowledgeFiles(config, { knowledgeId: "kb-1", workspaceId: "ws-1" });
    expect(filesAttempts).toBe(2);
    expect(result.files[0].fileId).toBe("f1");
  });

  it("文件内容请求必须带 workspace_id（否则平台 400）", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      calls.push(url);
      return new Response("abc", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const result = await getKnowledgeFileContent(config, { knowledgeId: "kb-1", fileId: "f1", workspaceId: "ws-1" });
    expect(result.bytes.toString()).toBe("abc");
    expect(calls.some(url => url.includes("/knowledges/kb-1/files/f1/content") && url.includes("workspace_id=ws-1"))).toBe(true);
  });

  it("文件内容超过读取上限时中止，避免大文件拖垮进程", async () => {
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/protocol/openid-connect/token")) return tokenResponse();
      return new Response("abcdef", { status: 200, headers: { "Content-Length": "6", "Content-Type": "application/octet-stream" } });
    });
    vi.stubGlobal("fetch", fetchImpl);
    await expect(getKnowledgeFileContent(config, { knowledgeId: "kb-1", fileId: "f1", workspaceId: "ws-1", maxBytes: 5 }))
      .rejects.toThrow("超过 5B 读取上限");
  });

  it("只读桥接把 repo 与分页参数写入 query，并解析内部记忆字段", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return json({ total: 21, page_num: 2, page_size: 20, memories: [
        { memory_id: "m1", content: "口径 A", type: "semantic_memory", last_update_time: "2026-11-22 05:50:24+00:00" },
      ] });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const result = await listMemoriesViaBridge({
      baseUrl: "http://bridge.test",
      token: "bridge-token",
      repoId: "repo-b",
      pageNum: 2,
      pageSize: 20,
    });
    expect(result.total).toBe(21);
    expect(result.memories[0]).toMatchObject({ memoryId: "m1", content: "口径 A", type: "semantic_memory", updatedAtMs: Date.parse("2026-11-22T05:50:24+00:00") });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/memories");
    expect(url.searchParams.get("repo")).toBe("repo-b");
    expect(url.searchParams.get("page_num")).toBe("2");
    expect(url.searchParams.get("page_size")).toBe("20");
    expect(calls[0].init).toMatchObject({ headers: { "X-Bridge-Token": "bridge-token" } });
  });
});
