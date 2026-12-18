import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

const name = "library-joint-277.txt";
const text = "跨账号联合验收：原件内容保持一致";
const bytes = Buffer.from(text, "utf8");

async function expectOriginal(page: Page, href: string) {
  const response = await page.request.get(href);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-disposition"]).toContain("attachment");
  expect(await response.body()).toEqual(bytes);
}

async function expectUnavailable(page: Page, href: string) {
  const response = await page.request.get(href);
  expect([403, 404]).toContain(response.status());
  expect(response.headers()["content-disposition"]).toBeUndefined();
  expect(await response.json()).toMatchObject({ error: expect.any(String) });
}

test("recycling revokes a retained original URL and a reopened preview, and restoring reopens only authorized reads", async ({
  page: owner,
  browser,
}) => {
  await loginProjectUser(owner);
  const api = projectApi(owner);
  const { id: projectId } = await api.project.create.mutate({
    name: "联合预览及下载 " + randomUUID(),
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
    accessLevel: "restricted",
  });
  const scope = { projectId };
  const projectVersion = async () =>
    (await api.project.get.query(scope)).project.version;
  await api.project.addMember.mutate({
    projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: await projectVersion(),
  });
  const uploaded = await owner.request.post("/api/project-files/upload", {
    multipart: {
      projectId: String(projectId),
      expectedProjectVersion: String(await projectVersion()),
      operationId: randomUUID(),
      title: name,
      occurredAt: new Date().toISOString(),
      materialStage: "需求分析",
      file: { name, mimeType: "text/plain", buffer: bytes },
    },
  });
  expect(uploaded.status()).toBe(201);
  const { item } = await uploaded.json();
  const originalPath = "/api/project-files/" + item.id + "/download";

  const options = { baseURL: new URL(owner.url()).origin };
  const memberContext = await browser.newContext(options);
  const outsiderContext = await browser.newContext(options);
  try {
    const member = await memberContext.newPage();
    const outsider = await outsiderContext.newPage();
    await loginProjectUser(outsider, "fixture-viewer");
    await loginProjectUser(member, "fixture-member");
    await member.goto("/#/projects/" + projectId + "?tab=sources");
    const open = member.getByRole("button", { name, exact: true });
    const dialog = member.getByRole("dialog", { name, exact: true });
    const close = dialog
      .getByRole("button", { name: "关闭", exact: true })
      .last();
    const download = dialog.getByRole("link", {
      name: "下载原文件",
      exact: true,
    });
    const previewGet = member.waitForResponse(
      r =>
        r.request().method() === "GET" &&
        new URL(r.url()).pathname === originalPath
    );
    await open.click();
    expect((await previewGet).status()).toBe(200);
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    await expect(download).toHaveAttribute("href", originalPath);
    const href = (await download.getAttribute("href"))!;
    await expectOriginal(owner, href);
    await expectOriginal(member, href);
    await expectUnavailable(outsider, href);

    // The owner's independent session commits while the member keeps the already-open dialog.
    const target = { ...scope, kind: "file" as const, id: String(item.id) };
    const recycled = await api.libraryRecycle.change.mutate({
      ...target,
      action: "recycle",
      expectedVersion: item.version,
      operationId: randomUUID(),
    });
    await expectUnavailable(owner, href);
    await expectUnavailable(member, href);
    await expectUnavailable(outsider, href);
    const deniedDownload = member.waitForResponse(
      r => r.request().method() === "GET" && new URL(r.url()).pathname === href
    );
    await download.click();
    expect([403, 404]).toContain((await deniedDownload).status());
    await expect(dialog.getByRole("alert")).toBeVisible();
    await close.click();
    await expect(dialog).toBeHidden();
    // Click the card retained in this tab. A reopened preview must re-read its server metadata.
    await open.click();
    await expect(dialog.getByRole("alert")).toContainText(/不可用|无权|不存在/);
    await expect(dialog.getByText(text, { exact: true })).toHaveCount(0);
    await expect(download).toHaveCount(0);
    await close.click();
    await member.reload();
    await expect(
      member.getByRole("navigation", { name: "项目资料分类" })
    ).toBeVisible();
    await expect(open).toHaveCount(0);
    expect(
      (
        await projectApi(member).projectMemory.listSources.query(scope)
      ).items.some(row => row.id === item.id)
    ).toBe(false);

    await api.libraryRecycle.change.mutate({
      ...target,
      action: "restore",
      expectedVersion: recycled.version,
      operationId: randomUUID(),
    });
    await expectOriginal(owner, href);
    await expectOriginal(member, href);
    await expectUnavailable(outsider, href);
    await member.reload();
    const restoredGet = member.waitForResponse(
      r => r.request().method() === "GET" && new URL(r.url()).pathname === href
    );
    await open.click();
    expect((await restoredGet).status()).toBe(200);
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    await expect(download).toHaveAttribute("href", href);
    const downloaded = member.waitForEvent("download");
    await download.click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe(name);
    expect(await file.failure()).toBeNull();
    expect(await readFile((await file.path())!)).toEqual(bytes);
  } finally {
    await Promise.all([memberContext.close(), outsiderContext.close()]);
  }
});
