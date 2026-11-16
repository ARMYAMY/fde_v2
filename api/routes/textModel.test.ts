import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textModelRoutes } from "./textModel";
import { LLM_CONFIG } from "../lib/llm";
import { textChatEndpoint } from "@contracts/textModel";

const state = vi.hoisted(() => ({ loggedIn: true }));
vi.mock("../context", () => ({ getSessionUserFromRequest: async () => state.loggedIn ? { id: 9001 } : null }));
const app = new Hono().route("/api/text-model", textModelRoutes);
const body = { messages: [{ role: "user", content: "Synthetic probe" }], max_tokens: 512 };
const request = (input: unknown = body) => app.request("http://fixture.invalid/api/text-model/chat", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-session" }, body: JSON.stringify(input) });
beforeEach(() => { state.loggedIn = true; vi.stubEnv("LLM_API_KEY", "test-only-server-provider-key"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("minimal authenticated text-model relay", () => {
  it("rejects anonymous calls before contacting the provider", async () => {
    state.loggedIn = false;
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    expect((await request()).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects invalid input and missing server configuration", async () => {
    expect((await request({ messages: [] })).status).toBe(400);
    vi.stubEnv("LLM_API_KEY", "");
    expect((await request()).status).toBe(503);
  });
  it.each([false, true])("forwards the server model and preserves the response (stream=%s)", async streaming => {
    const content = streaming ? 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n' : '{"choices":[{"message":{"content":"OK"}}]}';
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(content));
    vi.stubGlobal("fetch", fetch);
    const response = await request({ ...body, stream: streaming, model: "client-model-must-not-override-server" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(content);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(textChatEndpoint(LLM_CONFIG.baseUrl));
    expect(JSON.parse(init!.body as string).model).toBe(LLM_CONFIG.model);
    expect(init!.headers).toMatchObject({ Authorization: "Bearer test-only-server-provider-key" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("hides upstream error text and releases capacity after failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("synthetic-private-provider-error", { status: 401 })));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("synthetic-private-provider-error");
    vi.stubGlobal("fetch", vi.fn(async () => { throw Error("synthetic-private-network-error"); }));
    const failure = await request();
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain("synthetic-private-network-error");
  });
  it("rejects a concurrent call for the same member", async () => {
    let release!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
    const first = request();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect((await request()).status).toBe(429);
    release(new Response("{}"));
    await (await first).text();
  });
});
