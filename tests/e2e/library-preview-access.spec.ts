import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { assertTestEnvironment } from "../support/environment";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

const name = "合成资料预览权限.txt";
const original = "服务端预览正文";
const stale = "旧浏览器的资料副本";

async function uploadFixture(owner: Page) {
  const api = projectApi(owner);
  const { id: projectId } = await api.project.create.mutate({
    name: "合成预览异常项目",
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
    accessLevel: "restricted",
  });
  const version = (await api.project.get.query({ projectId })).project.version;
  const result = await owner.request.post("/api/project-files/upload", {
    multipart: {
      projectId: String(projectId),
      expectedProjectVersion: String(version),
      operationId: randomUUID(),
      title: name,
      occurredAt: new Date().toISOString(),
      file: {
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(original),
      },
    },
  });
  expect(result.status()).toBe(201);
  const { item } = await result.json();
  return { projectId, id: Number(item.id), key: String(item.storageKey) };
}

test("a different project's member cannot read the original; removing a current member denies a pending preview", async ({
  page,
  browser,
}) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { projectId, id } = await uploadFixture(page);
  const url = "/api/project-files/" + id + "/download";
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const member = await context.newPage();
    await loginProjectUser(member, "fixture-member");
    // This user belongs to the seeded project 1 but has no membership in the new restricted project.
    expect((await member.request.get(url)).status()).toBe(404);
    const version = (await api.project.get.query({ projectId })).project
      .version;
    await api.project.addMember.mutate({
      projectId,
      userId: 3,
      role: "developer",
      expectedProjectVersion: version,
    });
    await member.goto("/#/projects/" + projectId + "?tab=sources");
    const open = member.getByRole("button", { name, exact: true });
    const dialog = member.getByRole("dialog", { name, exact: true });
    await open.click();
    await expect(dialog.locator("pre")).toHaveText(original);
    await dialog
      .getByRole("button", { name: "关闭", exact: true })
      .last()
      .click();

    const detail = await api.project.get.query({ projectId });
    const membership = detail.members.find(person => person.userId === 3);
    if (!membership) throw new Error("Missing synthetic project membership");
    // Interleave a real membership removal between the dialog's metadata check and the actual GET.
    await member.route(
      "**" + url,
      async route => {
        await api.project.removeMember.mutate({
          projectId,
          memberId: membership.id,
          expectedProjectVersion: detail.project.version,
        });
        await route.continue();
      },
      { times: 1 }
    );
    const denied = member.waitForResponse(
      response => new URL(response.url()).pathname === url
    );
    await open.click();
    expect((await denied).status()).toBe(404);
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByText(original, { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("link", { name: "下载原文件" })).toHaveCount(
      0
    );
    expect((await member.request.get(url)).status()).toBe(404);
  } finally {
    await context.close();
  }
});

test("a missing original and a network interruption never fall back to the old browser copy; retry reads the restored file", async ({
  page,
}) => {
  await loginProjectUser(page);
  const { projectId, id, key } = await uploadFixture(page);
  const url = "/api/project-files/" + id + "/download";
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  await page.evaluate(
    async input => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("fde-project-library-files", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("files");
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      try {
        const tx = db.transaction("files", "readwrite");
        tx.objectStore("files").put(
          new File([input.stale], input.name, { type: "text/plain" }),
          [2, input.projectId, String(input.id)]
        );
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { stale, name, projectId, id }
  );

  // Move only the original created in this test, under the validated isolated attachment root.
  const { fileRoot } = assertTestEnvironment(process.env, process.cwd());
  expect(key.split("/")).toEqual([
    String(projectId),
    expect.stringMatching(/^[a-f0-9-]{36}\.txt$/i),
  ]);
  const target = path.join(fileRoot, key);
  const moved = target + ".unavailable";
  await rename(target, moved);
  const dialog = page.getByRole("dialog", { name, exact: true });
  try {
    const missing = page.waitForResponse(
      response => new URL(response.url()).pathname === url
    );
    await page.getByRole("button", { name, exact: true }).click();
    expect((await missing).status()).toBe(404);
    await expect(dialog.getByRole("alert")).toContainText(/缺失|不可用/);
    await expect(dialog.getByText(stale, { exact: true })).toHaveCount(0);
    await expect(dialog.locator("pre")).toHaveCount(0);
  } finally {
    await rename(moved, target);
  }

  const retry = dialog.getByRole("button", { name: "重试", exact: true });
  await page.route("**" + url, route => route.abort("connectionreset"), {
    times: 1,
  });
  await retry.click();
  await expect(dialog.getByRole("alert")).toContainText(/网络/);
  await expect(dialog.locator("pre")).toHaveCount(0);
  await retry.click();
  await expect(dialog.locator("pre")).toHaveText(original);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByText(stale, { exact: true })).toHaveCount(0);
});

test("approved project readers can preview and download only that project without gaining upload rights", async ({ page, browser }) => {
  await loginProjectUser(page);
  const owner = projectApi(page);
  const { projectId, id } = await uploadFixture(page);
  const other = await uploadFixture(page);
  const project = (await owner.project.get.query({ projectId })).project;
  const ctx = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const viewer = await ctx.newPage();
    await loginProjectUser(viewer, "fixture-viewer");
    const api = projectApi(viewer);
    const url = "/api/project-files/" + id + "/download";
    expect((await viewer.request.get(url)).status()).toBe(404);
    const request = await api.accessRequest.submit.mutate({
      objectId: projectId, objectType: "project", code: project.code, reason: "查阅资料",
    });
    if (request.status !== "pending") throw new Error("expected a new pending application");
    expect((await viewer.request.get(url)).status()).toBe(404);
    await owner.accessRequest.decide.mutate({ requestId: request.requestId, decision: "approved" });
    const list = await api.projectMemory.listSources.query({ projectId, includeArchived: true });
    expect(list.canReadRaw).toBe(false);
    expect(list.grantedFileIds).toContain(id);
    expect(list.items.find(row => row.id === id)).toMatchObject({ storageKey: null, originalFileName: name });
    const download = await viewer.request.get(url);
    expect(download.status()).toBe(200);
    expect(await download.text()).toBe(original);
    expect((await viewer.request.get("/api/project-files/" + other.id + "/download")).status()).toBe(404);
    await viewer.goto("/#/projects/" + projectId + "?tab=sources");
    await viewer.getByRole("button", { name, exact: true }).click();
    const dialog = viewer.getByRole("dialog", { name, exact: true });
    await expect(dialog.locator("pre")).toHaveText(original);
    await expect(dialog.getByRole("link", { name: "下载原文件" })).toHaveAttribute("href", url);
    await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();
    await expect(viewer.getByRole("button", { name: "上传资料" })).toHaveCount(0);
    const forbidden = await viewer.request.post("/api/project-files/upload", { multipart: {
      projectId: String(projectId), operationId: randomUUID(), expectedProjectVersion: String(project.version),
      title: "只读验证.txt", occurredAt: new Date().toISOString(),
      file: { name: "只读验证.txt", mimeType: "text/plain", buffer: Buffer.from("不应保存") },
    } });
    expect(forbidden.status()).toBe(403);
    expect((await owner.projectMemory.listSources.query({projectId})).items).toHaveLength(1);
  } finally {
    await ctx.close();
  }
});
