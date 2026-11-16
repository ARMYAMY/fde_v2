import { afterEach, describe, expect, it, vi } from "vitest";
import { aiDefaults } from "./aiServiceConfig";
import { LLM_CONFIG } from "../lib/llm";
import { providerCall, providerEndpoint } from "./aiProvider";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("TokenPlan model and provider routing", () => {
  it("uses the same new defaults for requests and persisted model metadata", () => {
    for (const key of ["LLM_BASE_URL", "LLM_MODEL", "ASR_BASE_URL", "ASR_MODEL"]) vi.stubEnv(key, "");
    const config = aiDefaults();
    expect(config.baseUrl).toBe("https://token.sensetime.com/api/v1");
    expect(config.model).toBe("sensenova-6.8-flash");
    expect(LLM_CONFIG.model).toBe(config.model);
    expect(LLM_CONFIG.baseUrl).toBe(config.baseUrl);
    expect(config.audioBaseUrl).toBe("https://api.senseaudio.cn");
    expect(config.audioModel).toBe("senseaudio-asr-pro-1.5-260319");
    vi.stubEnv("LLM_MODEL", "explicit-model-override");
    expect(aiDefaults().model).toBe("explicit-model-override");
    expect(LLM_CONFIG.model).toBe("explicit-model-override");
  });

  it.each([
    ["https://token.sensetime.com/api/v1", "https://token.sensetime.com/api/v1/chat/completions"],
    ["https://token.sensetime.com/api/v1///", "https://token.sensetime.com/api/v1/chat/completions"],
    ["https://provider.invalid/v1/", "https://provider.invalid/v1/chat/completions"],
    ["https://provider.invalid", "https://provider.invalid/v1/chat/completions"],
  ])("joins a complete or legacy base correctly: %s", (base, expected) => {
    expect(providerEndpoint(base, "/v1/chat/completions")).toBe(expected);
  });

  it.each([false, true])("routes text (stream=%s) and ASR independently", async stream => {
    for (const key of ["LLM_BASE_URL", "LLM_MODEL", "ASR_BASE_URL", "ASR_MODEL"]) vi.stubEnv(key, "");
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const config = { ...aiDefaults(), apiKey: "test-only-synthetic-provider-key", version: 0 };
    const text = providerCall(config, "background_text");
    const audio = providerCall(config, "settings_audio");
    try {
      await text.fetch("/v1/chat/completions", JSON.stringify({ model: config.model, messages: [{ role: "user", content: "Synthetic probe" }], stream }));
      const form = new FormData();
      form.append("model", config.audioModel);
      await audio.fetch("/v1/audio/transcriptions", form);
      expect(fetch.mock.calls[0]?.[0]).toBe("https://token.sensetime.com/api/v1/chat/completions");
      expect(fetch.mock.calls[1]?.[0]).toBe("https://api.senseaudio.cn/v1/audio/transcriptions");
    } finally { text.finish("test"); audio.finish("test"); }
  });
});
