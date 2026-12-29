// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { processTranscript } from "../src/lib/senseaudio";

afterEach(() => vi.unstubAllGlobals());

it("limits original-name retention to structured speakers in the actual knowledge-package request", async () => {
  const transcript = "李明（Li Ming、LiMing）确认排期，赵**等待资料。";
  const pack = { customer_summary: "李**确认排期", stakeholders: [{ speaker: "李明" }] };
  let request: { purpose: string; stream: boolean; messages: Array<{ role: string; content: string }> } | undefined;
  const fetchModel = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(input).toBe("/api/ai/chat");
    request = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(pack) } }] }), {
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchModel);

  const result = await processTranscript(transcript, {
    customerName: "合成提示词客户", customerIndustry: "制造业", participants: "李明、赵**",
  });

  expect(fetchModel).toHaveBeenCalledTimes(1);
  expect(request).toMatchObject({ purpose: "knowledge_package", stream: true, messages: [{ role: "user" }] });
  const prompt = request!.messages[0].content;
  const instructions = prompt.split("输入信息如下：")[0];
  expect(instructions).toContain("仅在 stakeholders[].speaker 中保留输入中明确提供的原始姓名或说话人标识");
  expect(instructions).toContain("不自行打码、不拼接或猜测缺失姓名，也不为保留原名新增字段");
  expect(instructions).toContain("customer_summary、one_minute_brief、角色说明、关注点、引文及其它正文中的姓名和其他个人信息、联系方式、商业机密继续脱敏");
  expect(prompt).toContain(`【录音转写稿】\n${transcript}`);
  expect(JSON.parse(result)).toEqual(pack);
});
