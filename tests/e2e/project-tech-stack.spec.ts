import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

const stackRow = (item: string) => ({
  id: crypto.randomUUID(), item, selection: "", version: "", purpose: "",
});

async function expandArchitecture(page: Page) {
  const panel = page.locator("details.fo-arch");
  const toggle = panel.locator(":scope > summary");
  await expect(toggle).toBeVisible();
  if (!(await panel.evaluate(el => (el as HTMLDetailsElement).open))) await toggle.click();
  return panel.getByRole("region", { name: "技术栈选型", exact: true });
}

async function openArchitecture(page: Page, projectId: number) {
  await page.goto("/#/projects/" + projectId + "?tab=overview");
  return expandArchitecture(page);
}

async function start(page: Page) {
  await loginProjectUser(page);
  const api = projectApi(page);
  // Both image and stack saves advance the project revision. Keep the shared CI fixtures intact.
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1, ownerUserId: 2, businessType: "project",
    name: "技术栈验收-" + crypto.randomUUID().slice(0, 8),
  });
  const { project } = await api.project.get.query({ projectId });
  await api.project.addMember.mutate({
    projectId, userId: 4, role: "observer", expectedProjectVersion: project.version,
  });
  const baseline = await api.project.getTechStack.query({ projectId });
  const result = await api.project.saveTechStack.mutate({
    projectId, expectedVersion: baseline.version, operationId: crypto.randomUUID(),
    rows: [stackRow("后端框架")],
  });
  const section = await openArchitecture(page, projectId);
  await section.getByRole("button", { name: "编辑技术栈" }).click();
  return { api, projectId, section, result, dialog: page.getByRole("dialog", { name: "编辑技术栈选型" }) };
}

test("edit, cancel, validate and share the ordered table; local history stays separate", async ({ page, browser }, info) => {
  const { api, projectId, section, dialog } = await start(page);
  await dialog.getByLabel("技术项 1", { exact: true }).fill("放弃的草稿");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(section.getByText("后端框架", { exact: true })).toBeVisible();
  await section.getByRole("button", { name: "编辑技术栈" }).click();
  await dialog.getByLabel("技术项 1", { exact: true }).fill("");
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  await expect(dialog.getByRole("alert")).toContainText("第 1 行");
  await dialog.getByLabel("技术项 1", { exact: true }).fill("  后端框架  ");
  const selection = dialog.getByLabel("选型 1", { exact: true });
  await selection.fill("𠮷".repeat(201));
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  await expect(dialog.getByRole("alert")).toContainText("200");
  await expect(selection).toHaveValue("𠮷".repeat(201));
  await selection.fill("FastAPI");
  await dialog.getByLabel("版本 1", { exact: true }).fill("1.0");
  await dialog.getByLabel("用途 1", { exact: true }).fill("提供项目接口");
  await dialog.getByRole("button", { name: "添加技术项" }).click();
  await dialog.getByLabel("技术项 2", { exact: true }).fill("数据库");
  await dialog.getByRole("button", { name: "添加技术项" }).click();
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  await expect(dialog).toBeHidden();
  const saved = await api.project.getTechStack.query({ projectId });
  expect(saved.rows.map(row => row.item)).toEqual(["后端框架", "数据库"]);
  const { user } = await api.auth.me.query();
  await page.evaluate(({ userId, projectId }) => {
    const key = "fde:project-ui:v1:" + userId + ":" + projectId;
    const local = JSON.parse(localStorage.getItem(key) || "{}");
    local.overview = {
      acceptance: "", keyItems: [], architecture: { system: [], business: [] }, ...local.overview,
      stack: [{ id: "local", item: "本机技术项", selection: "", version: "", purpose: "" }],
    };
    localStorage.setItem(key, JSON.stringify(local));
  }, { userId: user.id, projectId });
  await page.reload();
  await expandArchitecture(page);
  await expect(section.getByText("FastAPI", { exact: true })).toBeVisible();
  await expect(section.getByText("本机技术项", { exact: true })).toBeHidden();
  await section.getByText("本机旧技术栈（未同步）", { exact: true }).click();
  await expect(section.getByText("本机技术项", { exact: true })).toBeVisible();
  expect((await api.project.getTechStack.query({ projectId })).version).toBe(saved.version);
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const viewer = await context.newPage();
    await loginProjectUser(viewer, "fixture-viewer");
    const shared = await openArchitecture(viewer, projectId);
    await expect(shared.getByText("提供项目接口", { exact: true })).toBeVisible();
    await expect(shared.getByRole("button", { name: "编辑技术栈" })).toHaveCount(0);
    for (const width of [1440, 1024, 390, 375]) {
      await viewer.setViewportSize({ width, height: width < 500 ? 844 : 900 });
      await shared.scrollIntoViewIfNeeded();
      expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await info.attach("shared-stack-" + width, { body: await viewer.screenshot({ animations: "disabled" }), contentType: "image/png" });
    }
  } finally { await context.close(); }
});

test("stale table keeps its draft until the user compares and accepts the current version", async ({ page }) => {
  const { api, projectId, dialog, result } = await start(page);
  await dialog.getByLabel("用途 1", { exact: true }).fill("本次输入");
  await api.project.saveTechStack.mutate({
    projectId, expectedVersion: result.version, operationId: crypto.randomUUID(),
    rows: result.rows.map(row => ({ ...row, selection: "他人已保存的选型" })),
  });
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  const latest = dialog.getByRole("region", { name: "最新共享技术栈" });
  await expect(latest.getByText("他人已保存的选型", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("用途 1", { exact: true })).toHaveValue("本次输入");
  await expect(dialog.getByRole("button", { name: "保存技术栈" })).toBeDisabled();
  await latest.getByRole("button", { name: "已核对，继续编辑" }).click();
  await dialog.getByLabel("选型 1", { exact: true }).fill("他人已保存的选型");
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  await expect(dialog).toBeHidden();
  expect((await api.project.getTechStack.query({ projectId })).rows[0]).toMatchObject({
    selection: "他人已保存的选型", purpose: "本次输入",
  });
});

test("lost response retries the original operation and preserves later draft edits", async ({ page }) => {
  const { api, projectId, dialog, result } = await start(page);
  const pattern = "**/api/trpc/project.saveTechStack*";
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let intercepted!: () => void;
  const started = new Promise<void>(resolve => { intercepted = resolve; });
  await page.route(pattern, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    intercepted();
    await gate;
    await route.abort();
  });
  await dialog.getByLabel("用途 1", { exact: true }).fill("第一次修改");
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  try {
    await started;
    await expect(dialog.getByRole("button", { name: "保存中…" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "取消" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally { release(); }
  const retry = dialog.getByRole("button", { name: "核对并重试上次保存" });
  await expect(retry).toBeEnabled();
  await dialog.getByLabel("用途 1", { exact: true }).fill("第二次修改");
  await page.unroute(pattern);
  await retry.click();
  await expect(dialog.getByRole("alert")).toContainText("上次保存已确认");
  await expect(dialog.getByLabel("用途 1", { exact: true })).toHaveValue("第二次修改");
  const once = await api.project.getTechStack.query({ projectId });
  expect(once.version).toBe(result.version + 1);
  expect(once.rows[0].purpose).toBe("第一次修改");
  await dialog.getByRole("button", { name: "保存技术栈" }).click();
  await expect(dialog).toBeHidden();
  expect((await api.project.getTechStack.query({ projectId })).rows[0].purpose).toBe("第二次修改");
});

test("images and tech stack share independently across accounts and survive row removal", async ({ page, browser }) => {
  const { api, projectId, section, result: originalStack, dialog } = await start(page);
  await dialog.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "编辑架构图片" }).click();
  const images = page.getByRole("dialog", { name: "编辑技术架构" });
  await images.getByLabel("选择总体系统架构图图片").setInputFiles({
    name: "合成架构图.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"),
  });
  await images.getByRole("button", { name: "保存技术架构" }).click();
  await expect(images).toBeHidden();
  const image = page.getByRole("button", { name: "放大查看合成架构图.png" });
  await expect(image).toBeVisible();

  const savedPictures = await api.project.getArchitecture.query({ projectId });
  expect(savedPictures.system.map(picture => picture.name)).toEqual(["合成架构图.png"]);
  expect(await api.project.getTechStack.query({ projectId })).toEqual(originalStack);

  await section.getByRole("button", { name: "编辑技术栈" }).click();
  await dialog.getByLabel("选型 1", { exact: true }).fill("FastAPI");
  await dialog.getByLabel("版本 1", { exact: true }).fill("1.0");
  await dialog.getByLabel("用途 1", { exact: true }).fill("提供接口");
  await dialog.getByRole("button", { name: "保存技术栈", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await api.project.getArchitecture.query({ projectId })).toEqual(savedPictures);

  const viewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const viewer = await viewerContext.newPage();
    await loginProjectUser(viewer, "fixture-viewer");
    await openArchitecture(viewer, projectId);
    await viewer.reload();
    const sharedStack = await expandArchitecture(viewer);
    await expect(sharedStack.getByRole("row").last().getByRole("cell"))
      .toHaveText(["后端框架", "FastAPI", "1.0", "提供接口"]);
    const sharedImage = viewer.getByRole("img", { name: "合成架构图.png", exact: true });
    await expect(sharedImage).toBeVisible();
    await expect.poll(() => sharedImage.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(1);
    await expect(viewer.getByRole("button", { name: "编辑技术栈" })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "编辑架构图片" })).toHaveCount(0);
  } finally { await viewerContext.close(); }

  for (const action of ["取消", "保存技术栈"]) {
    await section.getByRole("button", { name: "编辑技术栈" }).click();
    await dialog.getByRole("button", { name: "移除技术项 1" }).click();
    await page.getByRole("dialog", { name: "删除这条技术选型？" })
      .getByRole("button", { name: "删除", exact: true }).click();
    await expect(dialog.getByLabel("技术项 1", { exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: action, exact: true }).click();
    await expect(dialog).toBeHidden();
    const saved = await api.project.getTechStack.query({ projectId });
    expect(saved.rows.map(row => row.item)).toEqual(action === "取消" ? ["后端框架"] : []);
    await expect(image).toBeVisible();
  }
  await image.click();
  await expect(page.getByRole("dialog", { name: "合成架构图.png" }).getByRole("img")).toBeVisible();
});
