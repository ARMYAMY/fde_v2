import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// The isolated launcher clears locale variables. Exercise a UTF-8 filesystem
// locale for this multilingual save-name scenario.
test.use({ launchOptions: { env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } } });

for (const width of [1440, 1024, 390, 375]) {
  test(`downloads the server original after preview and retry at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await loginProjectUser(page);
    const api = projectApi(page);
    const project = await api.project.create.mutate({
      name: "合成原件下载验收", businessType: "project", ownerUserId: 2, customerGroupId: 1,
    });
    const bytes = Buffer.from("\uFEFF  # 原始下载正文\r\n  保留空白  \r\n");
    const name = "原始 资料 (1)'号.MD";
    const response = await page.request.post("/api/project-files/upload", { multipart: {
      projectId: String(project.id), expectedProjectVersion: String((await api.project.get.query({ projectId: project.id })).project.version),
      title: "展示名称与原件名不同.MD", occurredAt: new Date().toISOString(), operationId: randomUUID(),
      file: { name, mimeType: "text/markdown", buffer: bytes },
    } });
    expect(response.status()).toBe(201);
    const { item } = await response.json();
    expect(item.originalFileName).toBe(name);
    await page.goto(`/#/projects/${project.id}?tab=sources`);
    await page.getByRole("button", { name: "展示名称与原件名不同.MD", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/原始下载正文/)).toBeVisible();
    const url = `**/api/project-files/${item.id}/download`;
    // Preview is already loaded. A new download must not reuse that browser copy.
    await page.route(url, route => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "下载权限已撤销，请联系项目负责人" }) }));
    const downloads: string[] = [];
    page.on("download", download => downloads.push(download.suggestedFilename()));
    await dialog.getByRole("link", { name: "下载原文件", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("下载权限已撤销");
    expect(downloads).toEqual([]);
    await page.unroute(url);
    // Check console errors on the normal path after the deliberate HTTP 403.
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    const authorized = page.waitForResponse(response =>
      response.url().endsWith(`/api/project-files/${item.id}/download`) && response.ok()
    );
    const downloaded = page.waitForEvent("download");
    await dialog.getByRole("link", { name: "重试下载原文件" }).click();
    const disposition = (await authorized).headers()["content-disposition"];
    expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(name);
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe(name);
    expect(await file.failure()).toBeNull();
    const result = await readFile((await file.path())!);
    expect(result).toEqual(bytes);
    expect(createHash("sha256").update(result).digest("hex")).toBe(item.fileSha256);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`library-download-${width}`, { body: await page.screenshot(), contentType: "image/png" });
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: "展示名称与原件名不同.MD", exact: true }).click();
    const again = page.waitForEvent("download");
    await page.getByRole("dialog").getByRole("link", { name: "下载原文件", exact: true }).click();
    const refreshed = await again;
    expect(refreshed.suggestedFilename()).toBe(name);
    expect(await refreshed.failure()).toBeNull();
    expect(await readFile((await refreshed.path())!)).toEqual(bytes);
    expect(errors).toEqual([]);
  });
}
