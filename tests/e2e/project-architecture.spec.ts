import { test, expect, type Page } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import fs from "node:fs/promises";
import {
  loginProjectUser as login,
  projectApi,
} from "../support/projectBrowser";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);
let projectId: number;
const projectName = "架构图片独立验收项目";
const picture = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: png,
});
async function open(page: Page) {
  await page.goto("/#/projects/" + projectId);
  await expect(
    page.getByRole("heading", { name: projectName, exact: true })
  ).toBeVisible();
  await page.locator("details.fo-arch > summary").click();
}
async function edit(page: Page) {
  await page.getByRole("button", { name: "编辑架构图片", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "编辑技术架构" })
  ).toBeVisible();
}
async function add(page: Page, section: string, names: string[]) {
  const dialog = page.getByRole("dialog", { name: "编辑技术架构" });
  await dialog.getByRole("tab", { name: new RegExp(section) }).click();
  await dialog
    .getByRole("tabpanel")
    .locator("input[type=file]")
    .setInputFiles(names.map(picture));
}
test.beforeEach(async ({ page }) => {
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === "http://127.0.0.1:4197"
      ? route.continue()
      : route.abort()
  );
  // Architecture publications advance the project revision. Use a fresh project per
  // case so existing AI candidates and other feature fixtures keep their own baseline.
  await login(page);
  const api = projectApi(page);
  const created = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: projectName,
    businessType: "project",
  });
  projectId = created.id;
  const { project } = await api.project.get.query({ projectId });
  await api.project.addMember.mutate({
    projectId,
    userId: 4,
    role: "observer",
    expectedProjectVersion: project.version,
  });
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`architecture shares multi-image sets and retains layout at ${viewport.width}`, async ({
    page,
    browser,
  }, info) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => {
      if (m.type() === "error") errors.push(m.text());
    });
    await open(page);
    const before = await projectApi(page).project.getArchitecture.query({
      projectId,
    });
    await projectApi(page).project.saveArchitecture.mutate({
      projectId,
      draftId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      expectedVersion: before.version,
      system: [],
      business: [],
    });
    await page.reload();
    await page.locator("details.fo-arch > summary").click();
    await edit(page);
    await add(page, "总体系统架构图", ["系统架构一.png", "系统架构二.png"]);
    await add(page, "核心业务流程图", ["业务流程.png"]);
    const dialog = page.getByRole("dialog", { name: "编辑技术架构" });
    await dialog
      .getByRole("button", { name: "保存技术架构", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("img", { name: "系统架构一.png", exact: true })
    ).toBeVisible();
    await page.reload();
    await page.locator("details.fo-arch > summary").click();
    await expect(
      page.getByRole("img", { name: "业务流程.png", exact: true })
    ).toBeVisible();
    await page
      .getByRole("button", { name: "放大查看系统架构一.png", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "系统架构一.png" })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await edit(page);
    await add(page, "总体系统架构图", ["取消的图片.png"]);
    await page
      .getByRole("dialog", { name: "编辑技术架构" })
      .getByRole("button", { name: "取消", exact: true })
      .click();
    expect(
      (await projectApi(page).project.getArchitecture.query({ projectId }))
        .system
    ).toHaveLength(2);
    const other = await browser.newContext({ viewport });
    const viewer = await other.newPage();
    try {
      await login(viewer, "fixture-viewer");
      await open(viewer);
      await expect(
        viewer.getByRole("img", { name: "系统架构二.png", exact: true })
      ).toBeVisible();
      await expect(
        viewer.getByRole("button", { name: "编辑架构图片", exact: true })
      ).toHaveCount(0);
    } finally {
      await other.close();
    }
    await page.locator("details.fo-arch").scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`architecture-${viewport.width}`, {
      body: await page.screenshot({ animations: "disabled", fullPage: true }),
      contentType: "image/png",
    });
  });
}

test("architecture retries the same staged JPEG after HTTP 500 and a mismatched receipt", async ({ page }) => {
  await open(page);
  await edit(page);
  const dialog = page.getByRole("dialog", { name: "编辑技术架构" });
  await dialog.getByRole("tab", { name: /核心业务流程图/ }).click();
  const jpeg = createCanvas(1200, 900).toBuffer("image/jpeg");
  await dialog.getByRole("tabpanel").locator("input[type=file]").setInputFiles({
    name: "流程图.jpg", mimeType: "image/jpeg", buffer: jpeg,
  });
  const save = dialog.getByRole("button", { name: "保存技术架构", exact: true });
  const keys: string[] = [];
  let publications = 0;
  page.on("request", request => {
    if (request.url().includes("/api/trpc/project.saveArchitecture")) publications++;
  });
  await page.route(`**/api/project-architecture/${projectId}/uploads`, async route => {
    const staged = await route.fetch();
    expect(staged.ok()).toBe(true);
    const receipt = await staged.json();
    keys.push(receipt.id);
    if (keys.length === 1)
      await route.fulfill({ status: 500, contentType: "text/html", body: "<html>gateway detail</html>" });
    else if (keys.length === 2)
      await route.fulfill({ json: { ...receipt, id: crypto.randomUUID() } });
    else await route.fulfill({ response: staged });
  });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("HTTP 500");
  await expect(dialog).not.toContainText("gateway detail");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("未收到匹配的图片上传回执");
  expect(publications).toBe(0);
  await save.click();
  await expect(dialog).toBeHidden();
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  expect(publications).toBe(1);
  await page.reload();
  await page.locator("details.fo-arch > summary").click();
  await expect(page.getByRole("img", { name: "流程图.jpg", exact: true })).toBeVisible();
  const saved = await projectApi(page).project.getArchitecture.query({ projectId });
  expect(saved.business.map(image => image.id)).toEqual([keys[0]]);
  expect(saved.system).toHaveLength(0);
});

test("architecture keeps partial-upload drafts, recovers a lost publication response and exports shared images", async ({
  page,
}) => {
  await open(page);
  await edit(page);
  await add(page, "总体系统架构图", ["重试一.png", "重试二.png"]);
  const updatedBefore = await page
    .locator(".p3-project-header-status")
    .innerText();
  let uploaded = 0;
  await page.route(`**/api/project-architecture/${projectId}/uploads`, async route => {
    uploaded++;
    if (uploaded === 2)
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "合成上传失败" }),
      });
    else await route.continue();
  });
  const dialog = page.getByRole("dialog", { name: "编辑技术架构" });
  await dialog
    .getByRole("button", { name: "保存技术架构", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("合成上传失败");
  await expect(dialog.getByRole("img", { name: "重试二.png" })).toBeVisible();
  expect(await page.locator(".p3-project-header-status").innerText()).toBe(
    updatedBefore
  );
  await page.unroute(`**/api/project-architecture/${projectId}/uploads`);
  await page.reload();
  await page.locator("details.fo-arch > summary").click();
  await edit(page);
  await expect(dialog.getByRole("img", { name: "重试二.png" })).toBeVisible();
  await page.route("**/api/trpc/project.saveArchitecture*", async route => {
    await route.fetch();
    await route.abort("failed");
  });
  await dialog
    .getByRole("button", { name: "保存技术架构", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await page.unroute("**/api/trpc/project.saveArchitecture*");
  const saved = await projectApi(page).project.getArchitecture.query({
    projectId,
  });
  expect(saved.system.filter(p => p.name === "重试一.png")).toHaveLength(1);
  // Populate only the server table so a browser-local fallback cannot satisfy the export assertion.
  const api = projectApi(page);
  const stack = await api.project.getTechStack.query({ projectId });
  await api.project.saveTechStack.mutate({
    projectId, expectedVersion: stack.version, operationId: crypto.randomUUID(),
    rows: [{ id: crypto.randomUUID(), item: "消息存储", selection: "SQLite", version: "3.46", purpose: "核对联合导出" }],
  });
  await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
  const exporter = page.getByRole("dialog", { name: "导出项目资料" });
  await expect(exporter).toBeVisible();
  await expect(
    exporter.getByText(
      new RegExp(saved.system.length + saved.business.length + " 张架构图")
    )
  ).toBeVisible();
  const selected = exporter.locator(".p57-export-module input:checked");
  while (await selected.count()) await selected.first().uncheck();
  await exporter.getByRole("checkbox", { name: /^项目概览/ }).check();
  await exporter
    .getByRole("radio", { name: "ZIP 资料包", exact: true })
    .check();
  const preview = exporter.locator(".p57-export-tree");
  await expect(preview.locator("li span")).toHaveText(["项目汇总.md", "01_项目概览.md", "架构图片/"]);
  await expect(preview.locator("li small")).toHaveText((saved.system.length + saved.business.length) + " 项");
  const zipResponse = page.waitForResponse(response =>
    response.url().endsWith("/api/project-export/zip") && response.request().method() === "POST"
  );
  const download = page.waitForEvent("download");
  await exporter
    .getByRole("button", { name: "导出所选内容", exact: true })
    .click();
  expect((await zipResponse).status()).toBe(200);
  const file = await download;
  const binary = await fs.readFile((await file.path())!);
  let overviewMarkdown = "";
  const images: { name: string; bytes: Buffer }[] = [];
  for (let offset = 0; binary.readUInt32LE(offset) === 0x04034b50;) {
    expect(binary.readUInt16LE(offset + 8)).toBe(0);
    const size = binary.readUInt32LE(offset + 18),
      names = binary.readUInt16LE(offset + 26),
      extra = binary.readUInt16LE(offset + 28);
    const name = binary
      .subarray(offset + 30, offset + 30 + names)
      .toString("utf8");
    const start = offset + 30 + names + extra;
    if (name === "01_项目概览.md") overviewMarkdown = binary.toString("utf8", start, start + size);
    if (name.startsWith("架构图片/"))
      images.push({ name, bytes: binary.subarray(start, start + size) });
    offset = start + size;
  }
  expect(images).toHaveLength(saved.system.length + saved.business.length);
  expect(images.some(i => i.name.includes("重试一.png"))).toBe(true);
  expect(overviewMarkdown).toContain("- 消息存储 · SQLite · 3.46 · 核对联合导出");
  for (const image of images) {
    expect(overviewMarkdown).toContain(image.name);
    expect(image.bytes).toEqual(png);
  }
});

test("architecture rejects stale drafts without altering the winning set", async ({
  page,
}) => {
  await open(page);
  await edit(page);
  await add(page, "总体系统架构图", ["冲突草稿.png"]);
  const before = await projectApi(page).project.getArchitecture.query({
    projectId,
  });
  await projectApi(page).project.saveArchitecture.mutate({
    projectId,
    draftId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    expectedVersion: before.version,
    system: before.system.map(i => i.id),
    business: before.business.map(i => i.id),
  });
  const dialog = page.getByRole("dialog", { name: "编辑技术架构" });
  await dialog
    .getByRole("button", { name: "保存技术架构", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("已更新");
  await expect(dialog.getByRole("img", { name: "冲突草稿.png" })).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  expect(
    (
      await projectApi(page).project.getArchitecture.query({ projectId })
    ).system.some(i => i.name === "冲突草稿.png")
  ).toBe(false);
});
