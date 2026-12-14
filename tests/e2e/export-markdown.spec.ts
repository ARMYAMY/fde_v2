import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Like library-download.spec.ts, restore the UTF-8 filesystem locale stripped by the CI launcher.
test.use({
  launchOptions: {
    env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  },
});

for (const width of [1440, 390]) {
  test(
    "server Markdown selection and download at " + width + "px",
    async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await loginProjectUser(page);
      const api = projectApi(page);
      const name = "合成导出 " + width;
      const { id } = await api.project.create.mutate({
        name,
        customerGroupId: 1,
        ownerUserId: 2,
        businessType: "project",
      });
      await page.goto("/#/projects/" + id + "?tab=sources");
      await page
        .getByRole("button", { name: "导出项目资料", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "导出项目资料" });
      await dialog.getByRole("radio", { name: "Markdown 汇总" }).check();
      await dialog.getByRole("button", { name: "清空", exact: true }).click();
      for (const module of [/^项目概览/, /^项目风险/])
        await dialog.getByRole("checkbox", { name: module }).check();
      const [file, response] = await Promise.all([
        page.waitForEvent("download"),
        page.waitForResponse(
          r =>
            r.url().endsWith("/api/project-export/markdown") &&
            r.request().method() === "POST"
        ),
        dialog.getByRole("button", { name: "导出所选内容" }).click(),
      ]);
      expect(response.status()).toBe(200);
      const disposition = response.headers()["content-disposition"];
      const suggested = decodeURIComponent(disposition.split("UTF-8''")[1]);
      expect(suggested).toContain(name + "-项目资料.md");
      expect(file.suggestedFilename()).toBe(suggested);
      expect(await file.failure()).toBeNull();
      const bytes = await readFile((await file.path())!);
      expect(Number(response.headers()["content-length"])).toBe(bytes.length);
      // Compare the actual file with raw HTTP bytes, independent of Chromium's
      // DevTools representation of a fetch consumed as a Blob. Same cookie and snapshot.
      const direct = await page.request.post(response.url(), {
        data: response.request().postDataJSON(),
      });
      expect(direct.status()).toBe(200);
      expect(direct.headers()["content-disposition"]).toBe(disposition);
      expect(bytes).toEqual(await direct.body());
      const body = bytes.toString("utf8");
      expect(body).toContain("# " + name);
      expect(body.match(/^## .+$/gm)).toEqual([
        "## 项目基本信息",
        "## 项目概览",
        "## 项目风险",
      ]);
      expect(body).toContain("## 项目风险\n\n暂无记录");
      await dialog.getByRole("button", { name: "完成", exact: true }).click();
    }
  );
}

async function downloadHistory(page: Page, mode: "only" | "joint" | "off") {
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导出项目资料" });
  const history = dialog.getByRole("checkbox", { name: "附带 AI 整理历史" });
  const submit = dialog.getByRole("button", { name: "导出所选内容" });
  await expect(history).not.toBeChecked();
  await dialog.getByRole("radio", { name: "Markdown 汇总" }).check();
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  if (mode !== "only")
    await dialog.getByRole("checkbox", { name: /^项目概览/ }).check();
  await history.check();
  await expect(dialog.getByText("AI整理历史", { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  if (mode === "off") {
    await history.uncheck();
    await expect(dialog.getByText("AI整理历史", { exact: true })).toHaveCount(
      0
    );
  }
  const [response, file] = await Promise.all([
    page.waitForResponse(
      r =>
        r.url().endsWith("/api/project-export/markdown") &&
        r.request().method() === "POST"
    ),
    page.waitForEvent("download"),
    submit.click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({
    projectId: 5,
    format: "md",
    history: mode !== "off",
    selected: mode === "only" ? [] : ["overview"],
  });
  const content = await readFile((await file.path())!, "utf8");
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(dialog).toBeHidden();
  return content;
}

test("new Markdown endpoint shares two reviewed batches across accounts and removes history when unchecked", async ({
  page,
  browser,
}) => {
  const url = "/#/projects/5?tab=overview";
  await loginProjectUser(page);
  await page.goto(url);
  const only = await downloadHistory(page, "only");
  expect(only.match(/^## .+$/gm)).toEqual(["## 项目基本信息", "## AI整理历史"]);
  expect(only.match(/^### 整理批次 #\d+$/gm)).toHaveLength(2);
  expect(only).toContain("交付确认新版");
  expect(only).toContain("保留旧版建议");
  expect(only).not.toMatch(/跨账号概览样例|待审核不可导出|内部引文/);
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const second = await context.newPage();
    await loginProjectUser(second, "fixture-member");
    await second.goto(url);
    const joint = await downloadHistory(second, "joint");
    const off = await downloadHistory(second, "off");
    expect(off).toContain("跨账号概览样例");
    expect(off).not.toMatch(/AI整理历史|整理批次|交付确认新版|保留旧版建议/);
    expect(joint).toBe(off + "\n" + only.slice(only.indexOf("## AI整理历史")));
  } finally {
    await context.close();
  }
});
