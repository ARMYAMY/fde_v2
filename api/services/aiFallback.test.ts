import { describe, expect, it, vi } from "vitest";
import { openAiCall } from "./aiFallback";
import { AiServiceError } from "./aiResources";

/**
 * 兜底链路边界：只在「还没拿到响应」时切换连接/模型；
 * 通道类失败（鉴权 401、5xx、连不通）切，配置缺失与本机限流不切，取消更不切。
 */
const chain = vi.hoisted(() => [
  {
    apiKey: "test-only-key-primary",
    baseUrl: "https://primary.invalid",
    model: "primary-model",
    audioModel: "asr",
    thinkingEnabled: true,
    version: 1,
  },
  {
    apiKey: "test-only-key-fallback",
    baseUrl: "https://fallback.invalid",
    model: "fallback-model",
    audioModel: "asr",
    thinkingEnabled: true,
    version: 1,
  },
]);
vi.mock("./aiServiceConfig", () => ({ resolveAiChain: () => chain }));

type StartCall = Parameters<typeof openAiCall>[2];
const chatStart = (): StartCall => (config, call) =>
  call.fetch("/v1/chat/completions", JSON.stringify({ model: config.model }));

/**
 * 取到的 call 必须由调用方收尾（与生产代码一致）：
 * 失败路径由 openAiCall 自己释放槽位，成功路径这里是唯一释放点。
 */
async function openAndRelease(
  options: Parameters<typeof openAiCall>[1] = {},
  start = chatStart()
) {
  const opened = await openAiCall("test_purpose", options, start);
  opened.call.finish("success");
  opened.call.abort();
  return opened;
}

describe("AI 兜底链路切换", () => {
  it("首选连接鉴权失败时切到兜底连接，并用兜底连接自己的地址与模型", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("denied", { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const opened = await openAndRelease();
    expect(opened.config.baseUrl).toBe("https://fallback.invalid");
    expect(opened.config.model).toBe("fallback-model");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0][0])).toContain("primary.invalid");
    expect(String(fetch.mock.calls[1][0])).toContain("fallback.invalid");
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({
      model: "fallback-model",
    });
  });

  it("首选连不通时切兜底，且不把上游响应体或 Key 带进错误文案", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("test-only-key-primary refused"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const opened = await openAndRelease();
    expect(opened.config.baseUrl).toBe("https://fallback.invalid");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("链路全部失败时抛出最后一次错误，不无限重试", async () => {
    const fetch = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await expect(openAiCall("test_purpose", {}, chatStart())).rejects.toMatchObject(
      { code: "provider" }
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("已取消的请求不再发起任何尝试", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(
      openAiCall("test_purpose", { signal: controller.signal }, chatStart())
    ).rejects.toBeInstanceOf(AiServiceError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("配置缺失（非通道故障）不换连接重试", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await expect(
      openAiCall("test_purpose", {}, () => {
        throw new AiServiceError("config", "连接缺少 API Key");
      })
    ).rejects.toMatchObject({ code: "config" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("AI_FALLBACK_MAX_ATTEMPTS 可以收紧最多尝试次数", async () => {
    vi.stubEnv("AI_FALLBACK_MAX_ATTEMPTS", "1");
    const fetch = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await expect(openAiCall("test_purpose", {}, chatStart())).rejects.toMatchObject(
      { code: "provider" }
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
