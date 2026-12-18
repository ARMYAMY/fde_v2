import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";

async function download(page: Page, format: "md" | "zip", selection: "only" | "joint" | "off") {
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导出项目资料" });
  const history = dialog.getByRole("checkbox", { name: /附带\s*AI\s*整理历史/ });
  await expect(history).not.toBeChecked();
  await dialog.getByRole("radio", { name: format === "md" ? "Markdown 汇总" : "ZIP 资料包" }).check();
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  if (selection !== "only") await dialog.getByRole("checkbox", { name: /^项目概览/ }).check();
  await history.check();
  if (selection === "off") await history.uncheck();
  const event = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "导出所选内容" }).click();
  const file = await event;
  const bytes = await readFile((await file.path())!);
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(dialog).toBeHidden();
  return bytes;
}

function zipMarkdown(bytes: Buffer) {
  const files = new Map<string, string>();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    expect(bytes.readUInt16LE(offset + 8)).toBe(0);
    const size = bytes.readUInt32LE(offset + 18);
    const end = offset + 30 + bytes.readUInt16LE(offset + 26);
    const name = bytes.toString("utf8", offset + 30, end);
    const start = end + bytes.readUInt16LE(offset + 28);
    expect(files.has(name)).toBe(false);
    files.set(name, bytes.toString("utf8", start, start + size));
    offset = start + size;
  }
  return files;
}

export async function checkOwnerHistory(page: Page, edited: string, localNote: string) {
  const markdown = (await download(page, "md", "only")).toString("utf8");
  expect(markdown).toContain("## AI整理历史");
  expect(markdown).not.toContain("## 项目概览");
  expect(markdown).not.toContain(localNote);
  expect(markdown).toContain(edited);
  expect(markdown).toContain("暂不采用的测试需求");
  expect(markdown).toContain("确认状态：未采用");
  expect(markdown).toContain("确认状态：已采用");
  expect(markdown).toContain("### 整理批次");
  return markdown.slice(markdown.indexOf("### 整理批次")).trimEnd();
}

export async function checkSecondHistory(page: Page, expectedBody: string) {
  const name = "07_AI整理历史.md";
  const files = zipMarkdown(await download(page, "zip", "joint"));
  expect(files.has("01_项目概览.md")).toBe(true);
  const history = files.get(name)!;
  expect(history).toContain("### 整理批次");
  expect(history.slice(history.indexOf("### 整理批次")).trimEnd()).toBe(expectedBody);
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().includes("projectMemory.exportAiHistory")) requests.push(request.url());
  });
  expect((await download(page, "md", "off")).toString("utf8")).not.toContain("## AI整理历史");
  expect(zipMarkdown(await download(page, "zip", "off")).has(name)).toBe(false);
  expect(requests).toEqual([]);
}
