import { describe, expect, it, vi } from "vitest";

import {
  __setCachedToken,
  callOpenJiuwenAgent,
  fetchOpenJiuwenToken,
  OpenJiuwenError,
  parseOpenJiuwenSse,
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

  it("token 端点失败抛 auth 错误", async () => {
    __setCachedToken(null);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, { error: "unauthorized_client", error_description: "Invalid client credentials" }));
    await expect(fetchOpenJiuwenToken(config, undefined, fetchImpl as unknown as typeof fetch)).rejects.toThrow(/Invalid client credentials/);
    __setCachedToken(null);
  });
});

describe("callOpenJiuwenAgent", () => {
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

  it("401/403 抛 auth 错误", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, { error_code: "x", error_msg: "认证失败" }));
    await expect(
      callOpenJiuwenAgent(config, "q", { token: "bad", fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toThrow(OpenJiuwenError);
  });
});
