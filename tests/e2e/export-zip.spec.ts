import { expect, test } from "@playwright/test";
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
