import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

const canvas = createCanvas(4, 4);
canvas.getContext("2d").fillRect(0, 0, 4, 4);
const png = canvas.toBuffer("image/png");
const file = (name: string) => ({ name, mimeType: "image/png", buffer: png });
for (const width of [1440, 390]) {
  test(`risk images upload, reconcile and share across accounts at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
      name: `风险图片验收-${width}`, businessType: "project" });
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(),
      description: "合成风险图片验收", impact: "medium", likelihood: "medium", ownerUserId: 2 });
    const url = `/#/projects/${projectId}?tab=risks`;
    await page.goto(url);
    const component = page.getByLabel("服务端风险图片");
    const add = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
    await expect(add).toBeEnabled();
    await expect(component).not.toContainText(/静态|像素|200\s*MB/);
    const limits = page.getByRole("tooltip");
    await add.focus();
    await expect(limits).toContainText(/PNG、JPEG 或 WebP.*10 MB.*10 张.*200 MB.*8192.*1600 万像素/);
    await add.blur();
    await expect(limits).toHaveCount(0);
    await add.hover();
    await expect(limits).toContainText("8192");
    await page.keyboard.press("Escape");
    await add.setInputFiles([file("first.png"), file("second.png")]);
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
    await expect(component).not.toContainText(/上传成功|已上传2张/);
    await component.getByRole("button", { name: "放大 first.png" }).click();
    await expect(page.getByRole("dialog", { name: "first.png" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member"); await member.goto(url);
      await expect(member.getByRole("button", { name: "放大 first.png" })).toBeVisible();
      await expect(member.getByLabel("服务端风险图片").locator("input[type=file]")).toHaveCount(0);
      expect(await member.getByRole("img", { name: "first.png", exact: true }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    } finally { await second.close(); }
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`risk-images-${width}`, { body: await component.screenshot({ type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    // Failure simulations intentionally create network/HTTP console messages; assertions above cover the healthy UI.
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`, async route => {
      if (route.request().postData()?.includes("lost.png")) { await route.fetch(); await route.abort("failed"); }
      else if (route.request().postData()?.includes("failed.png")) await route.fulfill({ status: 503, json: { error: "合成上传故障" } });
      else await route.continue();
    });
    await component.locator("input[type=file]").setInputFiles([file("lost.png"), file("failed.png")]);
    await expect(component.getByRole("button", { name: "放大 lost.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
    await page.unroute(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`);
    await component.getByRole("button", { name: "重试上传" }).click();
    await expect(component.getByRole("button", { name: "放大 failed.png" })).toBeVisible();
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/images/*`, async route => {
      if (route.request().method() === "DELETE") await route.fulfill({ status: 503, json: { error: "合成删除故障" } });
      else await route.continue();
    });
    await component.getByRole("button", { name: "删除图片 second.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByText("合成删除故障")).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
  });
}

test("invalid sizes create no risk upload requests or receipts, even across refresh and mixed selections", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "图片本地校验", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成图片大小校验", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const receipts = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === root + "/uploads" || path.startsWith(root + "/operations/")) requests.push(request.method());
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const component = page.getByLabel("服务端风险图片");
  const input = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
  const empty = { ...file("空文件.png"), buffer: Buffer.alloc(0) };
  const oversized = { ...file("超限.png"), buffer: Buffer.alloc(10 * 1024 * 1024 + 1) };
  await input.setInputFiles([empty, oversized]);
  await expect(component.getByRole("alert")).toContainText("空文件.png：文件为空，请重新选择图片");
  await expect(component.getByRole("alert")).toContainText("超限.png：图片超过10MB");
  await expect(component.getByRole("button", { name: /核对上传结果|重试上传/ })).toHaveCount(0);
  expect(await receipts()).toEqual([]);
  await page.reload();
  await expect(input).toBeAttached();
  await expect(component.getByRole("alert")).toHaveCount(0);
  await expect(component.getByRole("button", { name: "核对上传结果" })).toHaveCount(0);
  await expect(component).not.toContainText("上次上传");
  expect(await receipts()).toEqual([]);
  expect(requests).toEqual([]);

  await input.setInputFiles([empty, file("合规.png")]);
  await expect(component.getByRole("alert")).toContainText("空文件.png：文件为空");
  await expect(component.getByRole("button", { name: "放大 合规.png" })).toBeVisible();
  expect(requests).toEqual(["GET", "POST"]);
  expect(await receipts()).toEqual([]);
});

test("JPG and JPEG distinguish a missing upload from HTTP 500 after commit across refresh", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "图片上传回执核对", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成网关响应", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const component = page.getByLabel("服务端风险图片");
  const jpeg = (name: string) => ({ name, mimeType: "image/jpeg", buffer: canvas.toBuffer("image/jpeg") });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  let posts = 0;
  await page.route(`**${root}/uploads`, async route => {
    posts++;
    if (posts === 1) expect((await route.fetch()).ok()).toBe(true);
    await route.fulfill({ status: 500, contentType: "text/html", body: "<html>gateway detail</html>" });
  });
  await component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true })
    .setInputFiles([jpeg("已保存.jpeg"), jpeg("待重试.jpg")]);
  await expect(component.getByText("已上传1张，1张未完成，可重试")).toBeVisible();
  await expect(component.getByRole("button", { name: "放大 已保存.jpeg" })).toBeVisible();
  await expect(component).toContainText("图片上传失败（HTTP 500）");
  await expect(component).not.toContainText("gateway detail");
  expect(posts).toBe(2);
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const remaining = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  expect(remaining).toEqual([{ name: "待重试.jpg", key: expect.any(String), retry: "uncertain" }]);
  await page.reload();
  await component.getByRole("button", { name: "核对上传结果" }).click();
  await expect(component).toContainText("暂未查到本次上传记录");
  await expect(component).toContainText("上传结果尚未确认");
  await expect(component).not.toContainText("已核对上传结果");
  expect(posts).toBe(2);
  const retry = component.getByLabel("重新选择原文件重试 待重试.jpg");
  await retry.setInputFiles({ ...jpeg("待重试.jpg"), buffer: Buffer.alloc(0) });
  await expect(component.getByRole("alert")).toContainText("文件为空");
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage)).toEqual(remaining);
  expect(posts).toBe(2);
  await page.unroute(`**${root}/uploads`);
  await retry.setInputFiles(jpeg("待重试.jpg"));
  await expect(component.getByRole("alert")).toHaveCount(0);
  await expect(component.getByRole("button", { name: "放大 待重试.jpg" })).toBeVisible();
  const snapshot = await (await page.request.get(root)).json();
  expect(snapshot.images).toHaveLength(2);
  expect(snapshot.images).toContainEqual(expect.objectContaining({ name: "待重试.jpg", key: remaining[0].key }));
  expect(await (await page.request.get(`${root}/images/${remaining[0].key}`)).body()).toEqual(jpeg("待重试.jpg").buffer);
});

test("same-name selection after success and refresh uploads new bytes, while explicit retries keep their key", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "同名图片回执回归", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "同名不同字节", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const receiptKey = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const component = page.getByLabel("服务端风险图片");
  const input = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
  const snapshots = async () => (await (await page.request.get(root)).json()).images as { key: string; name: string }[];
  await input.setInputFiles(file("same.png"));
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
  const first = (await snapshots())[0];
  // An older app version may have persisted a successful receipt. Refresh must reconcile it.
  await page.evaluate(({ receiptKey, first }) => localStorage.setItem(receiptKey, JSON.stringify([{ key: first.key, name: first.name }])), { receiptKey, first });
  await page.reload();
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
  const changed = createCanvas(4, 4); changed.getContext("2d").fillStyle = "#ff0000";
  changed.getContext("2d").fillRect(0, 0, 4, 4);
  const different = changed.toBuffer("image/png");
  expect(different.equals(png)).toBe(false);
  const posted = page.waitForResponse(response => response.url().endsWith(root + "/uploads") && response.request().method() === "POST");
  await input.setInputFiles({ name: "same.png", mimeType: "image/png", buffer: different });
  const uploaded = await posted;
  expect(uploaded.status()).toBe(200);
  const uploadedKey = (await uploaded.json()).image.key;
  expect(uploadedKey).not.toBe(first.key);
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(2);
  const saved = await snapshots();
  const next = saved.find(image => image.key !== first.key)!;
  expect(next.key).toBe(uploadedKey);
  expect(await (await page.request.get(`${root}/images/${first.key}`)).body()).toEqual(png);
  expect(await (await page.request.get(`${root}/images/${next.key}`)).body()).toEqual(different);

  // Lose a real committed POST and its immediate receipt lookup, then explicitly retry the same key.
  let hideReceipt = false;
  await page.route(`**${root}/uploads`, async route => {
    await route.fetch(); hideReceipt = true; await route.abort("failed");
  });
  await page.route(`**${root}/operations/*`, async route => hideReceipt ? route.abort("failed") : route.continue());
  await input.setInputFiles(file("lost-refresh.png"));
  await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
  const lost = (await snapshots()).find(image => image.name === "lost-refresh.png")!;
  expect(lost).toBeTruthy();
  await page.unroute(`**${root}/uploads`); await page.unroute(`**${root}/operations/*`);
  await component.getByRole("button", { name: "重试上传" }).click();
  await expect(component.getByRole("button", { name: "重试上传" })).toHaveCount(0);
  expect((await snapshots()).filter(image => image.name === "lost-refresh.png")).toEqual([lost]);
  await page.reload();
  expect(await (await page.request.get(`${root}/images/${lost.key}`)).body()).toEqual(png);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
});

test("historical risk image notices reconcile by key and close locally across reloads", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "历史上传提示", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "旧上传结果核对", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const component = page.getByLabel("服务端风险图片");
  const receipts = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  const old = { key: crypto.randomUUID(), name: "同名.png" };
  const missing = { ...old, key: crypto.randomUUID(), retry: "uncertain" };
  const pending = { key: crypto.randomUUID(), name: "处理中.png" };
  const deleted = { key: crypto.randomUUID(), name: "已删除.png" };
  const seed = [deleted, old, missing];
  await page.evaluate(({ storage, seed }) => localStorage.setItem(storage, JSON.stringify(seed)), { storage, seed });
  const checked: string[] = [];
  const writes: string[] = [];
  const operation = { state: "uploading", image: pending, cleanupPending: false };
  let settled = false;
  await page.route(url => url.pathname === root || url.pathname.startsWith(root + "/"), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") {
      writes.push(path);
      return route.abort();
    }
    if (path === root) return route.fulfill({ json: { images: [], pending: [operation] } });
    const key = path.split("/").pop()!;
    checked.push(key);
    if (key === deleted.key || (key === missing.key && settled)) {
      return route.fulfill({ json: { state: "deleted", image: { key }, cleanupPending: false } });
    }
    if (key === old.key) return route.fulfill({ status: 503, body: "unavailable" });
    return route.fulfill({ contentType: "application/json", body: "null" });
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  await expect.poll(() => checked).toContain(missing.key);
  await expect.poll(receipts).toEqual([old, missing]);
  const close = component.getByRole("button", { name: "关闭上传提示 同名.png" });
  await expect(close).toHaveCount(1);
  await component.getByRole("button", { name: "查看其他 1 条上传提示" }).click();
  await expect(close).toHaveCount(2);
  await close.last().click();
  await expect.poll(receipts).toEqual([old, { ...missing, dismissed: true }]);
  await expect(close).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await close.click();
  await expect(close).toHaveCount(0);
  await expect(component.getByText(/处理中.png：上传未完成/)).toBeVisible();
  checked.length = 0;
  settled = true;
  await page.reload();
  await expect.poll(() => checked).toContain(missing.key);
  await expect.poll(receipts).toEqual([{ ...old, dismissed: true }]);
  await expect(component.getByRole("button", { name: "核对结果" })).toBeVisible();
  await expect(component).not.toContainText("同名.png");
  await expect(component.getByRole("button", { name: "核对上传结果" })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a late history lookup cannot erase an explicit retry or delete a new same-name image", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "核对与重试", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成迟到回执", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const old = { key: crypto.randomUUID(), name: "迟到.png" };
  await page.evaluate(({ storage, old }) => localStorage.setItem(storage, JSON.stringify([old])), { storage, old });
  let retrying = false;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const lookup = root + "/operations/" + old.key;
  await page.route(`**${lookup}`, async route => {
    if (retrying) return route.continue();
    markStarted();
    await hold;
    return route.fulfill({ json: { state: "active", image: old } });
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  await started;
  const component = page.getByLabel("服务端风险图片");
  await page.route(`**${root}/uploads`, route => route.fulfill({ status: 500, body: "proxy error" }));
  retrying = true;
  try {
    await component.getByLabel("重新选择原文件重试 迟到.png").setInputFiles(file(old.name));
    await expect(component.getByRole("button", { name: "重试上传" })).toBeEnabled();
  } finally {
    const late = page.waitForResponse(response => response.url().endsWith(lookup));
    release();
    await (await late).finished();
  }
  await page.unroute(`**${root}/uploads`);
  await component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file(old.name));
  const saved = component.getByRole("button", { name: "放大 迟到.png" });
  await expect(saved).toBeVisible();
  await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
  await component.getByRole("button", { name: "关闭上传提示 迟到.png" }).click();
  await expect(component).not.toContainText("HTTP 500");
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), storage))
    .toEqual([{ ...old, retry: "uncertain", dismissed: true }]);
  await page.unroute(`**${lookup}`);
  await page.reload();
  await expect(saved).toBeVisible();
  await expect(component.getByRole("button", { name: "关闭上传提示 迟到.png" })).toHaveCount(0);
  const { images } = await (await page.request.get(root)).json();
  expect(images).toHaveLength(1);
  expect(images[0].key).not.toBe(old.key);
  expect(await (await page.request.get(`${root}/images/${images[0].key}`)).body()).toEqual(png);
});

test("risk text, personnel and images remain consistent when ownership changes across accounts", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "风险三功能联合验收", businessType: "project" });
  for (const userId of [3, 4]) {
    const { project } = await api.project.get.query({ projectId });
    await api.project.addMember.mutate({ projectId, userId, role: "developer", expectedProjectVersion: project.version });
  }
  const detail = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: detail.project.version,
    description: "联合验收原描述", ownerUserId: 3 });
  const member = detail.members.find(person => person.userId === 3)!;
  const memberName = member.displayName || member.username;
  const url = `/#/projects/${projectId}?tab=risks`;
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const former = await context.newPage();
    await loginProjectUser(former, "fixture-member"); await former.goto(url);
    await former.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file("preserved.png"));
    await expect(former.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await former.getByRole("button", { name: "风险内容 " + risk.code, exact: true }).click();
    await former.getByRole("textbox", { name: "风险内容 " + risk.code, exact: true }).fill("联合验收已编辑描述");
    await former.getByRole("textbox", { name: "风险内容 " + risk.code, exact: true }).press("Enter");
    await expect(former.getByRole("button", { name: "风险内容 " + risk.code, exact: true })).toContainText("联合验收已编辑描述");
    await page.goto(url);
    await page.getByRole("button", { name: "编辑风险成员 " + risk.code }).click();
    await page.getByLabel("风险主负责人 " + risk.code, { exact: true }).selectOption("4");
    await page.getByRole("checkbox", { name: "风险协作人 " + memberName, exact: true }).check();
    await page.getByRole("button", { name: "保存人员", exact: true }).click();
    await expect(page.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
    await former.reload();
    await expect(former.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await expect(former.getByLabel(`添加风险图片 ${risk.id}`, { exact: true })).toHaveCount(0);
    await expect(former.getByRole("button", { name: "删除图片 preserved.png" })).toHaveCount(0);
    await expect(former.getByRole("article")).toContainText("联合验收已编辑描述");
    // Switch account in the isolated context; the new owner can modify the same server-backed images.
    await context.clearCookies();
    const current = await context.newPage();
    await loginProjectUser(current, "fixture-viewer"); await current.goto(url);
    await expect(current.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await current.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file("new-owner.png"));
    await expect(current.getByRole("button", { name: "放大 new-owner.png" })).toBeVisible();
    await current.getByRole("button", { name: "删除图片 new-owner.png" }).click();
    await current.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(current.getByRole("button", { name: "放大 new-owner.png" })).toHaveCount(0);
    await current.reload();
    await expect(current.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    const saved = (await api.projectRisk.list.query({ projectId }))[0];
    expect(saved).toMatchObject({ description: "联合验收已编辑描述", ownerUserId: 4 });
    expect((await api.projectRisk.people.query({ projectId })).risks[0].collaborators.map(person => person.userId)).toEqual([3]);
  } finally { await context.close(); }
});
