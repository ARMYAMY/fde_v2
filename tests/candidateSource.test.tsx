// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TRPCClientError } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CandidateSource, type CandidateSourceCitation } from "../src/components/customer/CandidateSource";

type SourceReader = ComponentProps<typeof CandidateSource>["readSource"];
type MaterialSource = Awaited<ReturnType<SourceReader>>;
let host: HTMLDivElement, root: Root;

function citation(content: string, quote: string, materialVersion = 3): CandidateSourceCitation {
  const start = content.indexOf(quote);
  return { materialVersion, quote, start, end: start + quote.length };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function flushFocus() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function render(value: CandidateSourceCitation | null | undefined, readSource: SourceReader) {
  await act(async () => root.render(<CandidateSource citation={value} readSource={readSource} />));
}
function button(text: string) {
  const element = Array.from(document.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  if (!element) throw Error(`Missing button ${text}`);
  return element;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
  await flushFocus();
}
function sourceRegion() {
  return document.querySelector<HTMLElement>('[role="region"][aria-label="材料原文"]');
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await flushFocus();
  host.remove(); vi.restoreAllMocks();
});

describe("candidate source with the shared dialog and citation rule", () => {
  it("reads the saved old version independently for two candidates and every reopening", async () => {
    const content = "第一版记录\n客户希望保留订单编号。\n客户承诺提供清单。";
    const firstQuote = "客户希望保留订单编号。", secondQuote = "客户承诺提供清单。";
    const source = { version: 3, fileName: "旧版会议.txt", content };
    const latest = { version: 7, fileName: "新版会议.txt", content: "新版原文已经变化。" };
    const readSource = vi.fn(async (version: number) => version === source.version ? source : latest);
    await act(async () => root.render(<>
      <CandidateSource citation={citation(content, firstQuote)} readSource={readSource} />
      <CandidateSource citation={citation(content, secondQuote)} readSource={readSource} />
    </>));
    const triggers = Array.from(host.querySelectorAll("button"));
    expect(readSource).not.toHaveBeenCalled();
    await click(triggers[0]);
    expect(sourceRegion()?.textContent).toBe(content);
    expect(sourceRegion()?.querySelector("mark")?.textContent).toBe(firstQuote);
    expect(document.body.textContent).toContain("旧版会议.txt");
    expect(document.body.textContent).toContain("版本 3");
    expect(document.body.textContent).not.toContain(latest.content);
    await click(button("关闭"));
    await click(triggers[1]);
    expect(sourceRegion()?.textContent).toBe(content);
    expect(sourceRegion()?.querySelector("mark")?.textContent).toBe(secondQuote);
    await click(button("关闭"));
    await click(triggers[0]);
    expect(readSource.mock.calls).toEqual([[3], [3], [3]]);
    expect(sourceRegion()?.querySelectorAll("mark")).toHaveLength(1);
  });

  it("keeps a full long quote and UTF-16 boundaries across emoji and original line breaks", async () => {
    const quote = `客户要求${"保留完整字段".repeat(15)}🙂结尾`;
    const content = `合成前言😀\r\n  ${quote}\r\n尾注`;
    const ref = citation(content, quote);
    const readSource = vi.fn<SourceReader>().mockResolvedValue({ version: 3, fileName: null, content });
    await render(ref, readSource);
    await click(button("查看原文"));
    const region = sourceRegion()!;
    expect(region.textContent).toBe(content);
    expect(region.querySelector("mark")?.textContent).toBe(quote);
    expect(region.firstChild?.textContent).toBe(content.slice(0, ref.start));
    expect(region.lastChild?.textContent).toBe(content.slice(ref.end));
    expect(region.tabIndex).toBe(0);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("已定位到引文。");
  });

  it.each([
    { name: "repeated complete quote", content: "重复引文。重复引文。", quote: "重复引文。", start: 0, end: 5 },
    { name: "overlapping repeated quote", content: "哈哈哈", quote: "哈哈", start: 0, end: 2 },
    { name: "negative offset", content: "唯一原文", quote: "唯一原文", start: -1, end: 4 },
    { name: "fractional offset", content: "唯一原文", quote: "唯一原文", start: 0.5, end: 4 },
    { name: "out-of-range end", content: "唯一原文", quote: "唯一原文", start: 0, end: 40 },
    { name: "mismatched range", content: "前言唯一原文", quote: "唯一原文", start: 0, end: 4 },
    { name: "unmatched punctuation", content: "唯一原文", quote: "“唯一原文”", start: 0, end: 4 },
    { name: "blank quote", content: "前言 后记", quote: " ", start: 2, end: 3 },
    { name: "legacy truncated range", content: "长引文".repeat(30), quote: "长引文".repeat(30), start: 0, end: 60 },
  ])("rejects $name without highlighting an inferred location", async ({ content, quote, start, end }) => {
    const readSource = vi.fn<SourceReader>().mockResolvedValue({ version: 3, fileName: "合成材料.txt", content });
    await render({ materialVersion: 3, quote, start, end }, readSource);
    await click(button("查看原文"));
    expect(document.querySelector('[role="status"]')?.textContent).toBe("无法在此材料版本中定位引文。");
    expect(sourceRegion()).toBeNull();
    expect(document.querySelector("mark")).toBeNull();
  });

  it("rejects a returned material version that differs from the saved citation", async () => {
    const content = "固定版本唯一引文";
    const readSource = vi.fn<SourceReader>().mockResolvedValue({ version: 8, fileName: "其他版本.txt", content });
    await render(citation(content, content), readSource);
    await click(button("查看原文"));
    expect(readSource).toHaveBeenCalledWith(3);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("此引文对应的材料版本不可用。");
    expect(sourceRegion()).toBeNull();
    expect(document.body.textContent).not.toContain("其他版本.txt");
  });

  it.each([null, undefined])("explains missing reliable evidence for %s without requesting a source", async value => {
    const readSource = vi.fn<SourceReader>();
    await render(value, readSource);
    expect(host.textContent).toBe("此候选缺少可靠的原文定位依据。");
    expect(host.querySelector("button")).toBeNull();
    expect(readSource).not.toHaveBeenCalled();
  });

  it("hides source lookup for an anonymized quote rather than reusing its original offsets", async () => {
    const quote = "陈明远确认需求范围。", content = `合成前言\n${quote}\n结束`;
    const original = citation(content, quote);
    const readSource = vi.fn<SourceReader>().mockResolvedValue({ version: 3, fileName: "合成原稿.txt", content });
    await render({ ...original, quote: "陈**确认需求范围。", anonymized: true }, readSource);
    expect(host.textContent).toBe("该引文包含已匿名姓名，原文定位已隐藏。");
    expect(host.querySelector("button")).toBeNull();
    expect(sourceRegion()).toBeNull();
    expect(document.querySelector("mark")).toBeNull();
    expect(readSource).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(quote);

    await render(original, readSource);
    await click(button("查看原文"));
    expect(readSource.mock.calls).toEqual([[3]]);
    expect(sourceRegion()?.querySelector("mark")?.textContent).toBe(quote);
  });

  it.each([
    ["FORBIDDEN", "你没有权限查看此材料的原文。"],
    ["NOT_FOUND", "此引文对应的材料版本不可用。"],
    ["INTERNAL_SERVER_ERROR", "暂时无法读取原文，请关闭后重试。"],
  ])("reports %s and rechecks access on the next opening", async (code, message) => {
    const content = "授权后可读的唯一引文";
    const error = Object.assign(new TRPCClientError("Synthetic private transport detail"), { data: { code } });
    const readSource = vi.fn<SourceReader>().mockRejectedValueOnce(error)
      .mockResolvedValue({ version: 3, fileName: null, content });
    await render(citation(content, content), readSource);
    await click(button("查看原文"));
    expect(document.querySelector('[role="status"]')?.textContent).toBe(message);
    expect(sourceRegion()).toBeNull();
    expect(document.body.textContent).not.toContain(error.message);
    await click(button("关闭"));
    await click(button("查看原文"));
    expect(readSource).toHaveBeenCalledTimes(2);
    expect(sourceRegion()?.textContent).toBe(content);
  });

  it("clears visible source text when the reader changes and discards an earlier reader response", async () => {
    const quote = "目标引文", oldContent = `原授权\n${quote}`, newContent = `新授权\n${quote}`;
    const ref = citation(oldContent, quote);
    const first = vi.fn<SourceReader>().mockResolvedValue({ version: 3, fileName: "原授权.txt", content: oldContent });
    const pending = deferred<MaterialSource>(), current = deferred<MaterialSource>();
    const second = vi.fn<SourceReader>().mockReturnValue(pending.promise);
    const third = vi.fn<SourceReader>().mockReturnValue(current.promise);
    await render(ref, first);
    await click(button("查看原文"));
    expect(sourceRegion()?.textContent).toBe(oldContent);
    await render(ref, second);
    expect(sourceRegion()).toBeNull();
    expect(document.body.textContent).not.toContain("原授权.txt");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("正在读取材料原文…");
    await render(ref, third);
    await act(async () => current.resolve({ version: 3, fileName: "新授权.txt", content: newContent }));
    expect(sourceRegion()?.textContent).toBe(newContent);
    await act(async () => pending.resolve({ version: 3, fileName: "迟到授权.txt", content: oldContent }));
    expect(sourceRegion()?.textContent).toBe(newContent);
    expect(document.body.textContent).not.toContain("迟到授权.txt");
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).toHaveBeenCalledTimes(1);
  });

  it("discards the pending response after closing and reads again when reopened", async () => {
    const quote = "固定引文", content = `原版\n${quote}`;
    const pending = deferred<MaterialSource>(), reopened = deferred<MaterialSource>();
    const readSource = vi.fn<SourceReader>().mockReturnValueOnce(pending.promise).mockReturnValueOnce(reopened.promise);
    await render(citation(content, quote), readSource);
    await click(button("查看原文"));
    await click(button("关闭"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click(button("查看原文"));
    await act(async () => pending.resolve({ version: 3, fileName: "已关闭请求.txt", content }));
    expect(sourceRegion()).toBeNull();
    expect(document.body.textContent).not.toContain("已关闭请求.txt");
    await act(async () => reopened.resolve({ version: 3, fileName: "重新授权.txt", content }));
    expect(sourceRegion()?.textContent).toBe(content);
    expect(document.body.textContent).toContain("重新授权.txt");
    expect(readSource.mock.calls).toEqual([[3], [3]]);
  });

  it("keeps focus within the named dialog and returns it to the trigger after Escape", async () => {
    const content = "键盘核对唯一原文";
    const readSource = vi.fn<SourceReader>().mockResolvedValue({ version: 3, fileName: null, content });
    await render(citation(content, content), readSource);
    const trigger = button("查看原文");
    trigger.focus();
    await click(trigger);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe("候选原文");
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("查看生成此候选时引用的材料。");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(dialog.id);
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    const region = sourceRegion()!, close = button("关闭");
    region.focus();
    await act(async () => { region.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(close);
    await act(async () => { close.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(region);
    await act(async () => { region.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await flushFocus();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
