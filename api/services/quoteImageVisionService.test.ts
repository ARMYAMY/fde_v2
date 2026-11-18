import { describe, expect, it, vi } from "vitest";
import type { ChatContentPart } from "../lib/llm";

vi.mock("../lib/llm", () => ({ chatJson: vi.fn() }));

import { chatJson } from "../lib/llm";
import { transcribeImageWithVision } from "./quoteImageVisionService";

const mockedChat = vi.mocked(chatJson);

describe("quote image vision transcription", () => {
  it("sends the image as an OpenAI-compatible data URL and trims the transcript", async () => {
    mockedChat.mockResolvedValueOnce({ text: "  客户需要知识库与培训。\n", unclear: false });
    const result = await transcribeImageWithVision({ dataBase64: "AAAA", mime: "image/png" });
    expect(result).toEqual({ text: "客户需要知识库与培训。", requiresReview: false });
    const messages = mockedChat.mock.calls[0][0];
    const content = messages[1].content as ChatContentPart[];
    expect(content).toEqual([
      { type: "text", text: expect.stringContaining("客户需求图片") },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
    expect(mockedChat.mock.calls[0][1]).toBeDefined();
    expect(mockedChat.mock.calls[0][2]).toMatchObject({ temperature: 0, maxTokens: 8000, maxAttempts: 2, operationTimeoutMs: 120_000 });
  });

  it("marks unclear or placeholder text for human review", async () => {
    mockedChat.mockResolvedValueOnce({ text: "金额 [?] 元", unclear: false });
    await expect(transcribeImageWithVision({ dataBase64: "AAAA", mime: "image/jpeg" }))
      .resolves.toMatchObject({ requiresReview: true });
    mockedChat.mockResolvedValueOnce({ text: "清楚的需求", unclear: true });
    await expect(transcribeImageWithVision({ dataBase64: "AAAA", mime: "image/webp" }))
      .resolves.toMatchObject({ requiresReview: true });
  });
});
