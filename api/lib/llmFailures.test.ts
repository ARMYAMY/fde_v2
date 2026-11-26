import {afterEach,beforeEach,describe,it,expect,vi} from "vitest";
import {z} from "zod";
import {chatJson,chatText} from "./llm";
// Transport tests isolate credential resolution; the real DB/encryption path is
// exercised through authenticated HTTP in aiServiceHttp.test.ts.
vi.mock("../services/aiServiceConfig",()=>{
  const config=()=>{
    if(!process.env.LLM_API_KEY)throw Error("No fixture key");
    return {apiKey:process.env.LLM_API_KEY,baseUrl:process.env.LLM_BASE_URL,model:"fixture",audioModel:"fixture",thinkingEnabled:true,version:0};
  };
  // 链路只有一条 fixture 连接：这些用例验证的是单次传输边界，不能被隐式兜底放大调用次数。
  return {resolveAiConfig:config,resolveAiChain:()=>[config()]};
});
const messages=[{role:"user" as const,content:"Synthetic facts only"}];
const schema=z.object({value:z.string()});
const valid=JSON.stringify({choices:[{message:{content:JSON.stringify({value:"fixture"})}}]});
beforeEach(()=>{vi.stubEnv("LLM_MOCK","0");vi.stubEnv("LLM_API_KEY","test-only-provider-secret");});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.useRealTimers();});
describe("LLM outage and response-stream boundaries",()=>{
  it("keeps the timeout active after headers until the entire response body arrives",async()=>{
    vi.useFakeTimers();let signal:AbortSignal|undefined,body!:ReadableStreamDefaultController<Uint8Array>;
    const stream=new ReadableStream<Uint8Array>({start(controller){body=controller;}});
    vi.stubGlobal("fetch",vi.fn(async(_url,init)=>{
      signal=init.signal;signal!.addEventListener("abort",()=>body.error(Error("body interrupted")),{once:true});
      return new Response(stream,{headers:{"Content-Type":"application/json"}});
    }));
    const outcome=chatJson(messages,schema,{maxAttempts:1}).then(value=>({value,error:undefined}),error=>({value:undefined,error}));
    await vi.advanceTimersByTimeAsync(180_001);
    const timedOut=signal?.aborted;
    // Release the deliberately stalled fixture on the vulnerable implementation,
    // so a failed assertion never leaves a hanging test or background process.
    if(!timedOut){body.enqueue(new TextEncoder().encode(valid));body.close();}
    const result=await outcome;
    expect(timedOut).toBe(true);expect(result.error).toMatchObject({kind:"network"});
  });
  it("times out before headers and does not retry an interrupted transport",async()=>{
    vi.useFakeTimers();const fetch=vi.fn((_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener("abort",()=>reject(Error("connection aborted")),{once:true})));
    vi.stubGlobal("fetch",fetch);
    const outcome=chatJson(messages,schema).catch(error=>error);
    await vi.advanceTimersByTimeAsync(180_001);
    expect(await outcome).toMatchObject({kind:"network"});expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("never copies provider response bodies or credentials into durable error messages",async()=>{
    const raw="upstream debug: Bearer test-only-provider-secret; private synthetic document text";
    const fetch=vi.fn(async()=>new Response(raw,{status:503}));vi.stubGlobal("fetch",fetch);
    const error=await chatJson(messages,schema,{maxAttempts:2}).catch(error=>error);
    expect(String(error)).toContain("503");expect(String(error)).not.toContain("test-only-provider-secret");
    // 5xx 属于通道故障：第一次失败即返回，不再自动重试（避免把等待时间翻倍）。
    expect(String(error)).not.toContain("private synthetic document");expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not expose arbitrary transport exception text and uses the job lifecycle for later recovery",async()=>{
    const fetch=vi.fn(async()=>{throw Error("connection failed with test-only-provider-secret and synthetic private text");});vi.stubGlobal("fetch",fetch);
    const error=await chatJson(messages,schema).catch(error=>error);
    expect(error).toMatchObject({kind:"network"});expect(String(error)).not.toContain("test-only-provider-secret");expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("fails closed without a provider key before attempting any request",async()=>{
    vi.stubEnv("LLM_API_KEY","");const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
    await expect(chatJson(messages,schema)).rejects.toMatchObject({kind:"config"});expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects an empty provider completion without persisting an empty success",async()=>{
    const fetch=vi.fn(async()=>new Response(JSON.stringify({choices:[]})));vi.stubGlobal("fetch",fetch);
    await expect(chatJson(messages,schema,{maxAttempts:2})).rejects.toThrow();expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("rejects malformed provider envelopes without exposing their raw response text",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("private synthetic provider body is not JSON")));
    const error=await chatJson(messages,schema,{maxAttempts:1}).catch(error=>error);
    expect(String(error)).toContain("无效JSON响应");expect(String(error)).not.toContain("private synthetic provider body");
  });
  it("preserves plain-text AI callers that share the same transport",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({choices:[{message:{content:"Synthetic plain text result"}}]}))));
    await expect(chatText(messages)).resolves.toBe("Synthetic plain text result");
  });
  it("does not retry a slow failed attempt, so a timeout is not doubled",async()=>{
    vi.useFakeTimers();
    const fetch=vi.fn(()=>new Promise<Response>(resolve=>setTimeout(()=>resolve(new Response("{}",{status:503})),40_000)));
    vi.stubGlobal("fetch",fetch);
    const outcome=chatJson(messages,schema,{maxAttempts:2}).then(value=>({value}),error=>({error}));
    await vi.advanceTimersByTimeAsync(40_100);
    const result=await outcome;
    expect(result).toEqual({error:expect.objectContaining({kind:"provider",message:expect.stringContaining("503")})});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
describe("streamed chat completions", () => {
  const sse = (events: string[]) => {
    const encoder = new TextEncoder();
    const body = events.map(e => `data: ${e}\n\n`).join("");
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          // 分两片推送：验证跨 chunk 的 SSE 行缓冲正确拼接。
          const bytes = encoder.encode(body);
          const half = Math.ceil(bytes.length / 2);
          controller.enqueue(bytes.slice(0, half));
          setTimeout(() => { controller.enqueue(bytes.slice(half)); controller.close(); }, 5);
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } }
    );
  };
  it("reassembles delta chunks into full content across split chunks", async () => {
    const delta = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
    vi.stubGlobal("fetch", vi.fn(async () => sse([
      delta('{"val'), delta('ue":"'), delta('fixture"}'), "[DONE]",
    ])));
    await expect(chatJson(messages, schema, { maxAttempts: 1 })).resolves.toEqual({ value: "fixture" });
  });
  it("ignores non-JSON heartbeat lines without aborting the stream", async () => {
    const delta = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
    vi.stubGlobal("fetch", vi.fn(async () => sse([": keep-alive", "data: not-json", delta('{"value":"fixture"}'), "[DONE]"])));
    await expect(chatJson(messages, schema, { maxAttempts: 1 })).resolves.toEqual({ value: "fixture" });
  });
  it("fails fast when a stream stalls between chunks", async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    // 只发一个分片后不再 end()：留一个始终打开的流，用于验证分片超时。
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')); } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } })));
    const outcome = chatJson(messages, schema, { maxAttempts: 1, operationTimeoutMs: 180_000 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(61_000);
    const error = await outcome;
    expect(error).toMatchObject({ kind: "network" });
    expect(String(error)).toContain("分片超时");
  });
  it("falls back to non-stream JSON when the endpoint ignores stream:true", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ value: "fixture" }) } }] }), { headers: { "Content-Type": "application/json" } })));
    await expect(chatJson(messages, schema, { maxAttempts: 1 })).resolves.toEqual({ value: "fixture" });
  });
});
describe("stream truncation detection", () => {
  it("reports a truncation cause instead of a bare validation failure when finish_reason=length", async () => {
    const encoder = new TextEncoder();
    const body = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '{"value":"never ' } }] }),
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'closes' } }], finish_reason: null }),
      'data: ' + JSON.stringify({ choices: [{ delta: {} }], finish_reason: "length" }),
      "data: [DONE]",
    ].map(e => e + "\n\n").join("");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      new ReadableStream<Uint8Array>({ start(c) { c.enqueue(encoder.encode(body)); c.close(); } }),
      { headers: { "Content-Type": "text/event-stream" } }
    )));
    const error = await chatJson(messages, schema, { maxAttempts: 1 }).catch(error => error);
    expect(error).toMatchObject({ kind: "provider" });
    expect(String(error)).toContain("长度上限截断");
  });
});
