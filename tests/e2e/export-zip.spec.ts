import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { readZipEntries } from "../../api/lib/minizip";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test.use({ launchOptions: { env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } } });

test("cancels a pending ZIP without saving and retries the same selection", async ({ page }) => {
  await loginProjectUser(page);
  const { id } = await projectApi(page).project.create.mutate({
    name: "合成资料包", customerGroupId: 1, ownerUserId: 2, businessType: "project",
  });
  await page.goto("/#/projects/" + id + "?tab=sources");
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导出项目资料" });
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /^项目概览/ }).check();
  const submit = dialog.getByRole("button", { name: "导出所选内容" });
  const downloads: string[] = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  const endpoint = "**/api/project-export/zip";
  // Hold just the first request in flight. Retry must reach the real server.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    await held;
    await route.abort();
  }, { times: 1 });
  try {
    await Promise.all([page.waitForRequest(endpoint), submit.click()]);
    await dialog.getByRole("button", { name: "取消导出" }).click();
    await expect(submit).toBeEnabled();
    await expect(dialog.getByText("导出完成")).toHaveCount(0);
    expect(downloads).toEqual([]);
  } finally {
    release();
  }
  const [file] = await Promise.all([page.waitForEvent("download"), submit.click()]);
  await expect(dialog.getByText("导出完成")).toBeVisible();
  expect(downloads).toEqual([file.suggestedFilename()]);
  expect(file.suggestedFilename()).toContain("合成资料包-项目资料.zip");
  expect(readZipEntries(await readFile((await file.path())!)).map(entry => entry.name))
    .toEqual(["项目汇总.md", "01_项目概览.md"]);
});

test("delivers the same two reviewed batches in server ZIP and Markdown after switching browsers", async ({
  page, browser,
}) => {
  const historyFile = "07_AI整理历史.md";
  async function download(current: Page, mode: "only" | "joint" | "off") {
    await current.getByRole("button", { name: "导出项目资料", exact: true }).click();
    const dialog = current.getByRole("dialog", { name: "导出项目资料" });
    await dialog.getByRole("button", { name: "清空", exact: true }).click();
    const toggle = dialog.getByRole("checkbox", { name: "附带 AI 整理历史" });
    await expect(toggle).not.toBeChecked();
    if (mode !== "only") await dialog.getByRole("checkbox", { name: /^项目概览/ }).check();
    await toggle.check();
    const preview = dialog.locator(".p57-export-tree li span");
    await expect(dialog.getByText(historyFile, { exact: true })).toBeVisible();
    if (mode === "off") await toggle.uncheck();
    const paths = [
      "项目汇总.md",
      ...(mode === "only" ? [] : ["01_项目概览.md"]),
      ...(mode === "off" ? [] : [historyFile]),
    ];
    await expect(preview).toHaveText(paths);
    const [downloaded, response] = await Promise.all([
      current.waitForEvent("download"),
      current.waitForResponse(r => r.url().endsWith("/api/project-export/zip") && r.request().method() === "POST"),
      dialog.getByRole("button", { name: "导出所选内容" }).click(),
    ]);
    expect(response.status()).toBe(200);
    const input = response.request().postDataJSON();
    expect(input).toMatchObject({
      projectId: 5, format: "zip", history: mode !== "off", selected: mode === "only" ? [] : ["overview"],
    });
    const files = readZipEntries(await readFile((await downloaded.path())!));
    expect(files.map(file => file.name)).toEqual(paths);
    const md = await current.request.post("/api/project-export/markdown", {
      data: { ...input, format: "md" },
    });
    expect(md.status()).toBe(200);
    expect(files[0].data).toEqual(await md.body());
    if (mode === "off")
      expect(files[0].data.toString()).not.toMatch(/AI整理历史|交付确认新版|保留旧版建议/);
    await dialog.getByRole("button", { name: "完成", exact: true }).click();
    await expect(dialog).toBeHidden();
    return files.find(file => file.name === historyFile)?.data;
  }

  await loginProjectUser(page);
  await page.goto("/#/projects/5?tab=sources");
  const owner = await download(page, "only");
  expect(owner?.toString()).toMatch(/交付确认新版[\s\S]+保留旧版建议/);
  expect(owner?.toString()).not.toMatch(/待审核不可导出|内部引文/);
  const fresh = await browser.newContext({
    baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 },
  });
  try {
    const member = await fresh.newPage();
    await loginProjectUser(member, "fixture-member");
    await member.goto("/#/projects/5?tab=sources");
    expect(await download(member, "joint")).toEqual(owner);
    expect(await download(member, "off")).toBeUndefined();
  } finally {
    await fresh.close();
  }
});
