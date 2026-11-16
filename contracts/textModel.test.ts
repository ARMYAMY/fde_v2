import { describe, expect, it } from "vitest";
import { DEFAULT_TEXT_BASE_URL, DEFAULT_TEXT_MODEL, textChatEndpoint } from "./textModel";

describe("production-only TokenPlan text routing", () => {
  it("selects the requested model and exact endpoint", () => {
    expect(DEFAULT_TEXT_MODEL).toBe("sensenova-6.8-flash");
    expect(textChatEndpoint(DEFAULT_TEXT_BASE_URL)).toBe("https://token.sensetime.com/api/v1/chat/completions");
  });
  it.each([
    ["https://token.sensetime.com/api/v1///", "https://token.sensetime.com/api/v1/chat/completions"],
    ["https://legacy.invalid", "https://legacy.invalid/v1/chat/completions"],
    ["https://compatible.invalid/v1/", "https://compatible.invalid/v1/chat/completions"],
  ])("handles complete and legacy bases: %s", (base, endpoint) => {
    expect(textChatEndpoint(base)).toBe(endpoint);
  });
});
