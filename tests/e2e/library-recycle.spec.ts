import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function categories(page: Page) {
  return page.getByRole("navigation", { name: "项目资料分类" });
}

async function requestRecycle(page: Page, name: string, action: "删除资料" | "移除仓库") {
  await page.getByRole("button", { name: "更多操作 " + name, exact: true }).click();
  await page.getByRole("menuitem", { name: action }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(name);
  return dialog;
}

async function exportLibrary(page: Page, count: number) {
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导出项目资料" });
  await expect(dialog.getByText(count + " 份当前关联资料", { exact: true })).toBeVisible();
  await expect(dialog.getByText(count + " 个仓库", { exact: true })).toBeVisible();
  await dialog.getByRole("radio", { name: "Markdown 汇总" }).check();
  await dialog.getByRole("button", { name: "清空", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /^资料库/ }).check();
  await dialog.getByRole("checkbox", { name: /^代码仓库/ }).check();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "导出所选内容" }).click();
  const file = await download;
  const contents = await readFile((await file.path())!, "utf8");
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  return contents;
}

for (const width of [1440, 390]) {
  test(`file and repository recycle, exact retry and second-member restore at ${width}px`, async ({ page, browser }, info) => {
    test.setTimeout(90_000);
    const viewport = { width, height: width === 390 ? 844 : 900 };
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      name: "合成回收项目 " + width, customerGroupId: 1, ownerUserId: 2, businessType: "project",
    });
    const scope = { projectId };
    const projectVersion = async () => (await api.project.get.query(scope)).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await projectVersion() });
    const bytes = Buffer.from("synthetic archive and restore example\n");
    const originalName = "source-fixture.txt";
    const name = "changed-fixture.txt";
    const repoName = "服务端仓库样例";
    const url = "https://github.com/fixture/recycle-example";
    const upload = await page.request.post("/api/project-files/upload", { multipart: {
      projectId: String(projectId), expectedProjectVersion: String(await projectVersion()), title: originalName,
      materialStage: "需求分析", operationId: randomUUID(), occurredAt: new Date().toISOString(),
      file: { name: originalName, mimeType: "text/plain", buffer: bytes },
    } });
    expect(upload.status()).toBe(201);
    const { item } = await upload.json();
    const repo = await api.libraryRepositories.save.mutate({
      projectId, id: null, expectedVersion: 0, operationId: randomUUID(), name: repoName, url,
      branch: "main", maintainerId: 3, description: "合成描述",
    });
    const sourceUrl = `/#/projects/${projectId}?tab=sources`;
    const download = `/api/project-files/${item.id}/download`;
    await page.goto(sourceUrl);
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport });
    try {
      const second = await context.newPage();
      await loginProjectUser(second, "fixture-member");
      const member = projectApi(second);
      await second.goto(sourceUrl);

      let dialog = await requestRecycle(page, originalName, "删除资料");
      await dialog.getByRole("button", { name: "取消" }).click();
      await expect(categories(page).getByRole("button", { name: /^回收站\s*0$/ })).toBeVisible();
      dialog = await requestRecycle(page, originalName, "删除资料");
      await member.projectMemory.updateSourceMetadata.mutate({
        sourceDocumentId: item.id, title: name, expectedVersion: item.version,
        expectedProjectVersion: await projectVersion(),
      });
      await dialog.getByRole("button", { name: "移入回收站" }).click();
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
      expect(await member.libraryRecycle.list.query(scope)).toEqual([]);

      const routePattern = "**/api/trpc/libraryRecycle.change*";
      const requests: string[] = [];
      await page.route(routePattern, async route => {
        requests.push(route.request().postData() ?? "");
        if (requests.length === 1) {
          const response = await route.fetch();
          const [entry] = await response.json();
          expect(entry.result.data.json).toMatchObject({ id: String(item.id), action: "recycle" });
          await route.abort("failed");
        } else {
          await route.continue();
        }
      });
      // Both preview implementations fetch this endpoint. Pause the member's actual read until
      // the owner's state change commits, after preview metadata has already been authorized.
      await second.reload();
      await second.route("**" + download, async route => {
        const confirmation = await requestRecycle(page, name, "删除资料");
        await confirmation.getByRole("button", { name: "移入回收站" }).click();
        await expect(categories(page).getByRole("button", { name: /^回收站\s*1$/ })).toBeVisible();
        await route.continue();
      }, {times: 1});
      const previewResponse = second.waitForResponse(response => new URL(response.url()).pathname === download);
      await second.getByRole("button", { name, exact: true }).click();
      expect((await previewResponse).status()).toBe(404);
      const preview = second.getByRole("dialog");
      await expect(preview.getByRole("alert")).toBeVisible();
      await expect(preview.getByText(bytes.toString("utf8").trim(), {exact: true})).toHaveCount(0);
      await expect(preview.getByRole("link", {name: "下载原文件"})).toHaveCount(0);
      await second.keyboard.press("Escape");
      expect(requests).toHaveLength(2);
      expect(requests[0]).toContain("operationId");
      expect(requests[1]).toEqual(requests[0]);
      await page.unroute(routePattern);
      await categories(page).getByRole("button", { name: /^代码仓库/ }).click();
      dialog = await requestRecycle(page, repoName, "移除仓库");
      await dialog.getByRole("button", { name: "移入回收站" }).click();
      await expect(categories(page).getByRole("button", { name: /^回收站\s*2$/ })).toBeVisible();

      await second.reload();
      for (const pattern of [/^全部资料\s*0$/, /^需求分析\s*0$/, /^代码仓库\s*0$/]) {
        await expect(categories(second).getByRole("button", { name: pattern })).toBeVisible();
      }
      expect((await second.request.get(download)).status()).toBe(404);
      const removedExport = await exportLibrary(second, 0);
      expect(removedExport).not.toContain(name);
      expect(removedExport).not.toContain(repoName);
      await categories(second).getByRole("button", { name: /^回收站\s*2$/ }).click();
      const filter = second.getByRole("combobox", { name: "回收站记录类型" });
      const search = second.getByRole("textbox", { name: "搜索文件或仓库" });
      await filter.selectOption("文件");
      await search.fill("CHANGED");
      const fileRow = second.getByRole("article").filter({ hasText: name });
      await expect(fileRow).toBeVisible();
      await expect(second.getByRole("article").filter({ hasText: repoName })).toHaveCount(0);
      const recycled = await member.libraryRecycle.list.query(scope);
      expect(recycled).toHaveLength(2);
      const fileReceipt = recycled.find(record => record.kind === "file")!;
      expect(fileReceipt).toMatchObject({ id: String(item.id), name, deletedBy: 2 });
      await expect(fileRow).toContainText("操作人：" + fileReceipt.deletedByName);
      await info.attach("回收记录-" + width, {
        body: await fileRow.screenshot({ type: "jpeg", quality: 30 }), contentType: "image/jpeg",
      });
      await search.fill("missing-match");
      await expect(second.getByText("没有匹配的回收记录", { exact: true })).toBeVisible();
      await search.fill("changed");
      await fileRow.getByRole("button", { name: "恢复" }).click();
      await second.getByRole("dialog").getByRole("button", { name: "恢复" }).click();
      await expect(categories(second).getByRole("button", { name: /^回收站\s*1$/ })).toBeVisible();
      await filter.selectOption("仓库");
      await search.fill("仓库样例");
      const repoRow = second.getByRole("article").filter({ hasText: repoName });
      await repoRow.getByRole("button", { name: "恢复" }).click();
      await second.getByRole("dialog").getByRole("button", { name: "恢复" }).click();
      await expect(categories(second).getByRole("button", { name: /^回收站\s*0$/ })).toBeVisible();

      await page.reload();
      await expect(categories(page).getByRole("button", { name: /^需求分析\s*1$/ })).toBeVisible();
      await expect(categories(page).getByRole("button", { name: /^代码仓库\s*1$/ })).toBeVisible();
      expect((await api.projectMemory.listSources.query(scope)).items).toMatchObject([
        { id: item.id, originalFileName: originalName, title: name, materialStage: "需求分析" },
      ]);
      expect(await api.libraryRepositories.list.query(scope)).toMatchObject([
        { id: repo.id, name: repoName, url, maintainerId: 3, description: "合成描述" },
      ]);
      const restored = await page.request.get(download);
      expect(restored.status()).toBe(200);
      expect(await restored.body()).toEqual(bytes);
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("dialog").getByText(bytes.toString("utf8").trim(), {exact: true})).toBeVisible();
      await expect(page.getByRole("dialog").getByRole("link", {name: "下载原文件"})).toBeVisible();
      await page.keyboard.press("Escape");
      const activeExport = await exportLibrary(page, 1);
      expect(activeExport).toContain(name + " · 需求分析");
      expect(activeExport).toContain(repoName + " · " + url);
    } finally {
      await context.close();
    }
  });
}
