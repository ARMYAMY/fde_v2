import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function openExport(page: Page) {
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  return page.getByRole("dialog", { name: "导出项目资料" });
}

test("server preview survives a failed request and detects a second member's change", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "合成导出清单",
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({
    projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: await version(),
  });
  const bytes = Buffer.from("synthetic original only");
  const response = await page.request.post("/api/project-files/upload", {
    multipart: {
      projectId: String(projectId),
      expectedProjectVersion: String(await version()),
      title: "inventory.txt",
      materialStage: "需求分析",
      operationId: randomUUID(),
      occurredAt: new Date().toISOString(),
      file: { name: "inventory.txt", mimeType: "text/plain", buffer: bytes },
    },
  });
  expect(response.status()).toBe(201);
  const { item } = await response.json();
  const url = "/#/projects/" + projectId + "?tab=sources";
  await page.goto(url);
  await page.evaluate(
    ({ projectId, id }) => {
      localStorage.setItem(
        "fde:project-ui:v1:2:" + projectId,
        JSON.stringify({
          libraryFiles: { [id]: { deletedAt: 123 } },
          libraryRepos: [{ name: "browser only" }],
        })
      );
    },
    { projectId, id: item.id }
  );
  await page.route(
    "**/api/trpc/*projectExport.inventory*",
    route => route.abort(),
    { times: 1 }
  );
  const dialog = await openExport(page);
  const submit = dialog.getByRole("button", { name: "导出所选内容" });
  await expect(dialog.getByRole("alert")).toContainText("清单读取失败");
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText("0 份当前关联资料")).toHaveCount(0);
  await dialog.getByRole("button", { name: "重新加载" }).click();
  const size = "1 份可读原文件 · " + bytes.length + " 字节";
  await expect(dialog.getByText(size)).toBeVisible();
  await expect(dialog.getByText("0 个仓库", { exact: true })).toBeVisible();
  await expect(dialog.getByText("资料/", { exact: true })).toBeVisible();
  await info.attach("inventory-desktop", {
    body: await dialog.screenshot({
      animations: "disabled",
      type: "jpeg",
      quality: 55,
    }),
    contentType: "image/jpeg",
  });
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  await expect(submit).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "附带 AI 整理历史" }).check();
  await expect(dialog.getByText("07_AI整理历史.md")).toBeVisible();
  await expect(submit).toBeEnabled();
  await dialog.getByRole("radio", { name: "Markdown 汇总" }).check();
  await expect(dialog.getByText("AI整理历史", { exact: true })).toBeVisible();
  await dialog.getByRole("checkbox", { name: "附带 AI 整理历史" }).uncheck();
  await dialog.getByRole("button", { name: "全选", exact: true }).click();
  await expect(submit).toBeEnabled();
  const ctx = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 390, height: 844 },
  });
  try {
    const second = await ctx.newPage();
    await loginProjectUser(second, "fixture-member");
    await second.goto(url);
    const mobile = await openExport(second);
    await expect(mobile.getByText(size)).toBeVisible();
    await expect(mobile.getByText("0 个仓库", { exact: true })).toBeVisible();
    await info.attach("inventory-mobile", {
      body: await mobile.screenshot({
        animations: "disabled",
        type: "jpeg",
        quality: 55,
      }),
      contentType: "image/jpeg",
    });
    await projectApi(second).libraryRepositories.save.mutate({
      projectId,
      id: null,
      expectedVersion: 0,
      operationId: randomUUID(),
      name: "共享清单",
      url: "https://github.com/fixture/inventory",
      branch: "main",
      maintainerId: 3,
      description: "Synthetic",
    });
    const downloads: string[] = [];
    page.on("download", d => downloads.push(d.suggestedFilename()));
    await submit.click();
    await expect(dialog.getByRole("alert")).toContainText("项目内容已变化");
    await expect(dialog.getByText("1 个仓库", { exact: true })).toBeVisible();
    expect(downloads).toEqual([]);
    await expect(submit).toBeEnabled();
  } finally {
    await ctx.close();
  }
});
