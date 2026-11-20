import { describe, expect, it, vi } from "vitest";
import { withAiTaskProgress, type AiTaskProgressEvent } from "../services/aiTaskProgress";
import { aiHasCapacity } from "../services/aiResources";

import {
  __getCachedToken,
  __setCachedToken,
  callOpenJiuwenAgent,
  fetchOpenJiuwenToken,
  listOpenJiuwenPlatformAgents,
  OpenJiuwenError,
  parseOpenJiuwenSse,
  pooledMap,
  resolveOpenJiuwenConfigFromEnv,
  type OpenJiuwenConfig,
} from "./openjiuwen";

const config: OpenJiuwenConfig = {
  authBase: "http://kc.example",
  realm: "jiuwen-test",
  clientId: "fde-integration",
  clientSecret: "secret-x",
  gateway: "http://gw.example",
  shortCode: "Xq2J3QLR",
  workspaceId: "7cc1b890588049ef8bd48fbb9ef7ac51",
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("parseOpenJiuwenSse", () => {
  it("聚合 summary_response 与 plugin_start，忽略 message/无效行", () => {
    const sse = [
      'data: {"event": "start", "createdTime": 1}',
      'data: {"event": "message", "content": "思考中"}',
      'data: {"event": "plugin_start", "plugin": {"name": "list_quote_baselines", "arguments": "{\\"category\\":\\"all\\"}", "tool_call_id": "tc1"}}',
      'data: {"event": "plugin_start", "plugin": {"name": "simulate_quote_margin", "arguments": "{}", "tool_call_id": "tc2"}}',
      'data: {"event": "summary_response", "content": "结论：可以报。\\n依据：红线之上。"}',
      'data: {"event": "done"}',
      'data: not-json',
      'data: [DONE]',
    ].join("\n");
    const parsed = parseOpenJiuwenSse(sse);
    expect(parsed.text).toBe("结论：可以报。\n依据：红线之上。");
    expect(parsed.toolCalls.map(t => t.name)).toEqual(["list_quote_baselines", "simulate_quote_margin"]);
    expect(parsed.toolCalls[0].arguments).toContain("all");
  });

  it("缺 summary_response 抛 protocol 错误", () => {
    expect(() => parseOpenJiuwenSse('data: {"event": "done"}')).toThrow(OpenJiuwenError);
    expect(() => parseOpenJiuwenSse('data: {"event": "done"}')).toThrow(/summary_response/);
  });

  it("SSE error 事件抛 agent 错误", () => {
    expect(() => parseOpenJiuwenSse('data: {"event": "error", "message": "boom"}')).toThrow(OpenJiuwenError);
  });
});

describe("resolveOpenJiuwenConfigFromEnv", () => {
  const full = {
    OPENJIUWEN_AUTH_BASE: "http://172.16.1.17:18083",
    OPENJIUWEN_REALM: "jiuwen-test",
    OPENJIUWEN_CLIENT_ID: "fde-integration",
    OPENJIUWEN_CLIENT_SECRET: "s",
    OPENJIUWEN_GATEWAY: "http://172.16.1.17:18080/",
    OPENJIUWEN_AGENT_SHORT_CODE: "Xq2J3QLR",
    OPENJIUWEN_WORKSPACE_ID: "7cc1...",
  };
  it("完整环境变量解析成功并去掉尾部斜杠", () => {
    const resolved = resolveOpenJiuwenConfigFromEnv(full as NodeJS.ProcessEnv);
    expect(resolved.gateway).toBe("http://172.16.1.17:18080");
    expect(resolved.shortCode).toBe("Xq2J3QLR");
  });
  it("缺项抛 config 错误", () => {
    expect(() => resolveOpenJiuwenConfigFromEnv({} as NodeJS.ProcessEnv)).toThrow(OpenJiuwenError);
  });
  it("非 http(s) 地址抛 config 错误", () => {
    expect(() => resolveOpenJiuwenConfigFromEnv({ ...full, OPENJIUWEN_GATEWAY: "172.16.1.17:18080" } as NodeJS.ProcessEnv)).toThrow();
  });
});

describe("fetchOpenJiuwenToken", () => {
  it("client_credentials 取 token 并缓存复用", async () => {
    __setCachedToken(null);
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-1", expires_in: 300 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    const first = await fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch);
    expect(first).toBe("tok-1");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = (fetchImpl.mock.calls[0]?.[0] as string);
    expect(url).toContain("/realms/jiuwen-test/protocol/openid-connect/token");
    // 缓存期内不再请求
    const second = await fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch);
    expect(second).toBe("tok-1");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    __setCachedToken(null);
  });

  it("changing credentials or gateway never reuses the former configuration's token", async () => {
    __setCachedToken(null);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "old", expires_in: 300 }))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "new", expires_in: 300 }));
    expect(await fetchOpenJiuwenToken(config, undefined, fetchImpl)).toBe("old");
    expect(await fetchOpenJiuwenToken({ ...config, clientSecret: "changed", gateway: "http://another.example" }, undefined, fetchImpl)).toBe("new");
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ redirect: "error" });
    __setCachedToken(null);
  });

  it("shares refreshes only for matching credentials and keeps other waiters alive when one cancels", async () => {
    __setCachedToken(null);
    let finish!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "other", expires_in: 300 }));
    const controller = new AbortController();
    const cancelled = fetchOpenJiuwenToken(config, controller.signal, fetchImpl);
    const shared = fetchOpenJiuwenToken(config, undefined, fetchImpl);
    const other = fetchOpenJiuwenToken({ ...config, clientSecret: "different" }, undefined, fetchImpl);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ kind: "network" });
    await expect(other).resolves.toBe("other");
    expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(false);
    finish(jsonResponse(200, { access_token: "shared", expires_in: 300 }));
    await expect(shared).resolves.toBe("shared");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    __setCachedToken(null);
  });

  it("does not replay a generation when the gateway cannot confirm its outcome", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 502 }));
    await expect(callOpenJiuwenAgent(config, "模拟需求", { token: "test-token", fetchImpl })).rejects.toMatchObject({ status: 502 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("token 端点失败抛 auth 错误", async () => {
    __setCachedToken(null);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, { error: "unauthorized_client", error_description: "Invalid client credentials" }));
    await expect(fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch)).rejects.toMatchObject({ kind: "auth", message: "openJiuwen 认证失败 (HTTP 401)" });
    __setCachedToken(null);
  });

  it("coalesces concurrent in-flight token fetches to prevent thundering herd", async () => {
    __setCachedToken(null);
    let resolveFetch!: (res: Response) => void;
    const fetchPromise = new Promise<Response>(resolve => { resolveFetch = resolve; });
    const fetchImpl = vi.fn().mockImplementation(() => fetchPromise);

    const call1 = fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch);
    const call2 = fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch);
    const call3 = fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch);

    resolveFetch(jsonResponse(200, { access_token: "coalesced-tok", expires_in: 300 }));

    const [t1, t2, t3] = await Promise.all([call1, call2, call3]);
    expect(t1).toBe("coalesced-tok");
    expect(t2).toBe("coalesced-tok");
    expect(t3).toBe("coalesced-tok");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    __setCachedToken(null);
  });
});

describe("callOpenJiuwenAgent", () => {
  it("publishes answer deltas before the final summary without leaking reasoning or tool arguments", async () => {
    const events: AiTaskProgressEvent[] = [];
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    const fetchImpl = vi.fn(async () => new Response(body));
    const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n`);
    const pending = withAiTaskProgress(event => events.push(event), () => callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl }));
    stream.enqueue(encode({ event: "message", reasoning_content: "HIDDEN-THOUGHT" }));
    stream.enqueue(encode({ event: "plugin_start", plugin: { name: "tool", arguments: "PRIVATE-ARGS" } }));
    const visible = encode({ event: "message", content: "结论：请复核" });
    // Split inside a UTF-8 code point as a real network transport may do.
    const boundary = visible.indexOf(0xe7) + 1;
    stream.enqueue(visible.slice(0, boundary)); stream.enqueue(visible.slice(boundary));
    await vi.waitFor(() => expect(events).toContainEqual({ type: "text", text: "结论：请复核", replace: false }));
    expect(JSON.stringify(events)).not.toMatch(/HIDDEN-THOUGHT|PRIVATE-ARGS/);
    stream.enqueue(encode({ event: "summary_response", content: "结论：最终确认" })); stream.close();
    expect((await pending).text).toBe("结论：最终确认");
    expect(events.at(-1)).toEqual({ type: "text", text: "结论：最终确认", replace: true });
  });
  it("进度过滤器只发布可展示文本：原始结构化输出不写进进度，最终正文按过滤器校正", async () => {
    const events: AiTaskProgressEvent[] = [];
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    const fetchImpl = vi.fn(async () => new Response(body));
    const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n`);
    const filter = { feed: (chunk: string) => chunk.includes("SAFE") ? "SAFE" : "", final: (text: string) => text.includes("SAFE") ? "SAFE-FINAL" : "" };
    const pending = withAiTaskProgress(event => events.push(event), () => callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, progressFilter: filter }));
    stream.enqueue(encode({ event: "message", content: '{"secret":"RAW-DATA' }));
    stream.enqueue(encode({ event: "message", content: '","reply":"SAFE"}' }));
    await vi.waitFor(() => expect(events).toContainEqual({ type: "text", text: "SAFE", replace: false }));
    expect(JSON.stringify(events)).not.toMatch(/RAW-DATA/);
    stream.enqueue(encode({ event: "summary_response", content: '{"secret":"RAW-DATA","reply":"SAFE-FINAL"}' })); stream.close();
    const final = await pending;
    expect(final.text).toContain("RAW-DATA");
    expect(events.at(-1)).toEqual({ type: "text", text: "SAFE-FINAL", replace: true });
    expect(JSON.stringify(events)).not.toMatch(/RAW-DATA/);
  });
  it("aborts a stalled upstream and releases its concurrency lease at the shared deadline", async () => {
    let signal!: AbortSignal;
    const cancel = vi.fn();
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      signal = init!.signal as AbortSignal;
      return new Response(new ReadableStream({ cancel }));
    });
    await expect(callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, operationTimeoutMs: 25 })).rejects.toThrow(/超时/);
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(aiHasCapacity()).toBe(true);
  });
  const sseBody = [
    'data: {"event": "plugin_start", "plugin": {"name": "simulate_quote_margin", "arguments": "{}", "tool_call_id": "tc"}}',
    'data: {"event": "summary_response", "content": "可以报。"}',
  ].join("\n");

  it("带 token 调 chat 并解析 SSE", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(sseBody, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    const reply = await callOpenJiuwenAgent(config, "这单怎么报？", {
      token: "tok",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(reply.text).toBe("可以报。");
    expect(reply.toolCalls[0].name).toBe("simulate_quote_margin");
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v1/0/agent-manager/agents/chat/Xq2J3QLR");
    expect(url).toContain("workspace_id=7cc1b890588049ef8bd48fbb9ef7ac51");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect((init.headers as Record<string, string>)["X-Invoke-Mode"]).toBe("PUBLISHED");
    expect(JSON.parse(String(init.body)).query).toBe("这单怎么报？");
  });

  it("401/403 抛 auth 错误并使 token 缓存失效以触发后续自愈", async () => {
    __setCachedToken({ token: "cached-token-1", expiresAt: Date.now() + 100_000 });
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, { error_code: "x", error_msg: "认证失败" }));
    await expect(
      callOpenJiuwenAgent(config, "q", { token: "cached-token-1", fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toThrow(OpenJiuwenError);
    expect(__getCachedToken()).toBeNull();
  });

  it("遭遇 401 时自动重新获取 Token 并透明重试一次", async () => {
    __setCachedToken({ token: "expired-token", expiresAt: Date.now() + 100_000 });
    let agentCalls = 0;
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/protocol/openid-connect/token")) {
        return jsonResponse(200, { access_token: "refreshed-token", expires_in: 300 });
      }
      agentCalls++;
      if (agentCalls === 1) {
        return jsonResponse(401, { error_code: "token_expired", error_msg: "Token 过期" });
      }
      return new Response(`data: ${JSON.stringify({ event: "summary_response", content: "重试成功" })}\n\n`);
    });

    const reply = await callOpenJiuwenAgent(config, "hi", { fetchImpl: fetchImpl as unknown as typeof fetch, deferAudit: true });
    expect(reply.text).toBe("重试成功");
    expect(__getCachedToken()?.token).toBe("refreshed-token");
    __setCachedToken(null);
  });

  it("按网页工作流协议发送输入，只取成功终态的输出", async () => {
    const payload = { items: [], questions: ["请确认范围"] };
    const finished = { event: "workflow_finished", data: { status: { code: 0 }, outputs: { responseContent: JSON.stringify(payload) } } };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(`data: ${JSON.stringify(finished)}\n\n`));
    const result = await callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, targetKind: "workflow", deferAudit: true });
    expect(JSON.parse(result.text)).toEqual(payload);
    const [url, request] = fetchImpl.mock.calls[0];
    expect(url).toContain(`/v1/0/agent-manager/workflows/chat/${config.shortCode}/conversations/${result.requestId}?workspace_id=`);
    expect(JSON.parse(String(request?.body))).toEqual({ inputs: { query: "fixture" } });
  });

  it("不会把失败的工作流终态当作成功输出", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('data: {"event":"workflow_finished","data":{"status":{"code":2},"outputs":{"responseContent":"看似有结果"}}}\n\n'));
    await expect(callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, targetKind: "workflow" })).rejects.toMatchObject({ kind: "agent" });
  });

  it("兼容已发布网关的无 status 终态，但要求正常到达结束节点", async () => {
    const payload = JSON.stringify({ items: [], questions: ["核对验收"] });
    const end = { event: "message", data: { node_type: "End", origin: payload, is_finished: true } };
    const finished = { event: "workflow_finished", data: { answer: payload, should_interrupt: false } };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response([end, finished].map(e => `data: ${JSON.stringify(e)}\n\n`).join("")));
    await expect(callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, targetKind: "workflow" })).resolves.toMatchObject({ text: payload });
    fetchImpl.mockResolvedValue(new Response(`data: ${JSON.stringify(finished)}\n\n`));
    await expect(callOpenJiuwenAgent(config, "fixture", { token: "tok", fetchImpl, targetKind: "workflow" })).rejects.toMatchObject({ kind: "protocol" });
  });
});

describe("listOpenJiuwenPlatformAgents", () => {
  const listPayload = {
    count: 1,
    agent_list: [{
      agent_id: "b2f0d399-bd95-4d66-ac84-ccfcabbff48b",
      name: "FDE报价专家",
      description: "报价助手",
      status: "published",
      creator: "严文会",
      update_time: 1794971379000,
    }],
  };

  it("读取 Agent 名称/发布状态并取已发布网页渠道短码", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/channels")) {
        return jsonResponse(200, {
          count: 1,
          channel_list: [{ short_code: "Xq2J3QLR", channel_type: "WEB_PAGE", status: "released" }],
        });
      }
      return jsonResponse(200, listPayload);
    });
    const agents = await listOpenJiuwenPlatformAgents(config, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      agentId: "b2f0d399-bd95-4d66-ac84-ccfcabbff48b",
      name: "FDE报价专家",
      status: "published",
      shortCode: "Xq2J3QLR",
      channelStatus: "released",
      channelType: "WEB_PAGE",
    });
    expect(String((fetchImpl.mock.calls[0] as [string])[0])).toContain(
      "/v1/0/agent-manager/agents?workspace_id=7cc1b890588049ef8bd48fbb9ef7ac51"
    );
    __setCachedToken(null);
  });

  it("渠道接口失败时仍返回 Agent 目录，短码为空", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/channels")) return jsonResponse(500, { error_msg: "boom" });
      return jsonResponse(200, listPayload);
    });
    const agents = await listOpenJiuwenPlatformAgents(config, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(agents[0].name).toBe("FDE报价专家");
    expect(agents[0].shortCode).toBeNull();
    __setCachedToken(null);
  });

  it("目录接口 401 抛 auth 错误", async () => {
    __setCachedToken({ token: "tok", expiresAt: Date.now() + 120_000 });
    const fetchImpl = vi.fn(async () => jsonResponse(401, { error_msg: "认证失败" }));
    await expect(
      listOpenJiuwenPlatformAgents(config, { fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toMatchObject({ kind: "auth", status: 401 });
    __setCachedToken(null);
  });
});

describe("pooledMap", () => {
  it("按固定并发上限执行任务并保持结果顺序", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [10, 20, 30, 40, 50, 60, 70];
    const results = await pooledMap(items, 3, async (val, idx) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active -= 1;
      return `${idx}:${val * 2}`;
    });
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(results).toEqual([
      "0:20", "1:40", "2:60", "3:80", "4:100", "5:120", "6:140"
    ]);
  });
});
